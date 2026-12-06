import { createStorage, StorageEnum } from '../base/index.js';
import type { BaseStorageType, ValueOrUpdateType } from '../base/index.js';

type AsrProviderIdType = 'elevenlabs' | 'gemini' | 'doubao';

interface AsrCredentialsType {
  elevenlabsApiKey: string;
  /** Google AI Studio key, used for the Gemini Live transcription model. */
  geminiApiKey: string;
  /** Volcengine speech API key (new console: a single `X-Api-Key`). */
  doubaoApiKey: string;
  /** Legacy Volcengine console credentials: APP ID + Access Token. */
  doubaoAppId: string;
  doubaoAccessToken: string;
  /** Volcengine resource id, e.g. `volc.seedasr.sauc.duration`. */
  doubaoResourceId: string;
}

const DOUBAO_DEFAULT_RESOURCE_ID = 'volc.seedasr.sauc.duration';

const ASR_CREDENTIAL_DEFAULTS: AsrCredentialsType = {
  elevenlabsApiKey: '',
  geminiApiKey: '',
  doubaoApiKey: '',
  doubaoAppId: '',
  doubaoAccessToken: '',
  doubaoResourceId: DOUBAO_DEFAULT_RESOURCE_ID,
};

let lastSource: AsrCredentialsType | null | undefined;
let lastValue: AsrCredentialsType = ASR_CREDENTIAL_DEFAULTS;

/** Values stored before a provider existed lack its fields. */
const normalize = (value: Partial<AsrCredentialsType> | null | undefined): AsrCredentialsType => {
  if (!value) return ASR_CREDENTIAL_DEFAULTS;
  if (value === lastSource) return lastValue;
  const normalized = { ...ASR_CREDENTIAL_DEFAULTS, ...value };
  if (!normalized.doubaoResourceId) normalized.doubaoResourceId = DOUBAO_DEFAULT_RESOURCE_ID;
  lastSource = value as AsrCredentialsType;
  lastValue = normalized;
  return normalized;
};

const baseStorage: BaseStorageType<AsrCredentialsType> = createStorage<AsrCredentialsType>(
  'asr-credentials',
  ASR_CREDENTIAL_DEFAULTS,
  {
    storageEnum: StorageEnum.Sync,
    liveUpdate: true,
  },
);

const asrCredentialsStorage: BaseStorageType<AsrCredentialsType> = {
  get: async () => normalize(await baseStorage.get()),
  set: (value: ValueOrUpdateType<AsrCredentialsType>) => {
    if (typeof value === 'function') {
      const updater = value as (prev: AsrCredentialsType) => Promise<AsrCredentialsType> | AsrCredentialsType;
      return baseStorage.set(async prev => updater(normalize(prev)));
    }
    return baseStorage.set(normalize(value));
  },
  subscribe: listener => baseStorage.subscribe(listener),
  getSnapshot: () => normalize(baseStorage.getSnapshot()),
};

/** Whether the credentials needed by `provider` are filled in. */
const hasAsrCredentials = (provider: AsrProviderIdType, credentials: AsrCredentialsType): boolean => {
  if (provider === 'gemini') return !!credentials.geminiApiKey.trim();
  if (provider === 'doubao') {
    return (
      !!credentials.doubaoApiKey.trim() || (!!credentials.doubaoAppId.trim() && !!credentials.doubaoAccessToken.trim())
    );
  }
  return !!credentials.elevenlabsApiKey.trim();
};

export type { AsrCredentialsType, AsrProviderIdType };
export { ASR_CREDENTIAL_DEFAULTS, asrCredentialsStorage, DOUBAO_DEFAULT_RESOURCE_ID, hasAsrCredentials };
