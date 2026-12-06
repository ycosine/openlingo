export type AsrSessionStatus = 'idle' | 'preparing' | 'capturing' | 'listening' | 'paused' | 'reconnecting' | 'error';

/** Realtime speech-to-text backends the user can switch between. */
export type AsrProviderId = 'elevenlabs' | 'gemini' | 'doubao';

/**
 * Where the live transcript is shown.
 * - `overlay`: subtitles drawn on the video, timed against its playback
 *   position (YouTube only).
 * - `sidepanel`: a scrolling transcript in the browser side panel. Works for
 *   any tab that plays audio and needs no timeline tracking.
 */
export type AsrDisplay = 'overlay' | 'sidepanel';

/** Whose voice a transcript line is: the tab's audio, or the user's microphone. */
export type AsrSpeaker = 'other' | 'me';

/** State of the optional microphone ("me") stream of a side-panel session. */
export interface AsrMicState {
  status: AsrSessionStatus;
  /** `MIC_PERMISSION` when the extension has no microphone access yet. */
  error?: string;
}

export const MIC_PERMISSION_ERROR = 'MIC_PERMISSION';

export interface AsrPlaybackContext {
  /** YouTube video id in overlay mode; `tab:<id>` for side-panel sessions. */
  videoId: string;
  videoTimeMs: number;
  playbackRate: number;
}

export interface AsrWord {
  text: string;
  start: number;
  end: number;
  type?: string;
}

export interface AsrSessionState {
  tabId: number;
  videoId: string;
  status: AsrSessionStatus;
  error?: string;
  /** The error ended the stream but capture is intact; a re-anchor can resume. */
  recoverable?: boolean;
  detectedLanguage?: string;
  display?: AsrDisplay;
  provider?: AsrProviderId;
  /** Title of the captured tab, for the side panel header. */
  title?: string;
}

export interface AsrCommittedEvent {
  tabId: number;
  videoId: string;
  sessionId: string;
  text: string;
  words: AsrWord[];
  languageCode?: string;
  anchorVideoTimeMs: number;
  playbackRate: number;
}

/** One finalized utterance in the side-panel transcript. */
export interface AsrTranscriptSegment {
  id: number;
  text: string;
  /** Epoch ms when the utterance was committed. */
  at: number;
  languageCode?: string;
  /** Absent = the tab's audio. */
  speaker?: AsrSpeaker;
}

/** Snapshot the side panel loads when it opens mid-session. */
export interface AsrTranscriptSnapshot {
  state: AsrSessionState | null;
  segments: AsrTranscriptSegment[];
  partial: string;
  /** Utterance in progress on the microphone stream. */
  partialMe: string;
  mic: AsrMicState | null;
}

/** Live updates broadcast to extension pages (side panel). */
export type AsrPanelEvent =
  | { type: 'OL_ASR_EVENT'; kind: 'state'; state: AsrSessionState }
  | { type: 'OL_ASR_EVENT'; kind: 'partial'; tabId: number; text: string; speaker?: AsrSpeaker }
  | { type: 'OL_ASR_EVENT'; kind: 'mic'; tabId: number; mic: AsrMicState }
  | { type: 'OL_ASR_EVENT'; kind: 'committed'; tabId: number; segment: AsrTranscriptSegment }
  | { type: 'OL_ASR_EVENT'; kind: 'cleared'; tabId: number };

/** What the offscreen document needs to open a provider stream. */
export type AsrAuth =
  | { provider: 'elevenlabs'; token: string }
  | { provider: 'gemini'; apiKey: string }
  /** Doubao authenticates with handshake headers the background injects. */
  | { provider: 'doubao' };

export interface YouTubeAsrContext {
  ok: boolean;
  videoId?: string;
  videoTimeMs?: number;
  playbackRate?: number;
  hasNativeCaptions?: boolean;
  message?: string;
}

export interface AsrPrepareResponse {
  ok: boolean;
  prepared?: boolean;
  message?: string;
}

export interface AsrStartResponse {
  ok: boolean;
  message?: string;
}

export const ASR_PROVIDER_LABELS: Record<AsrProviderId, string> = {
  elevenlabs: 'ElevenLabs Scribe',
  gemini: 'Gemini Live',
  doubao: '豆包 (Volcengine)',
};

export const sidePanelMediaKey = (tabId: number): string => `tab:${tabId}`;
