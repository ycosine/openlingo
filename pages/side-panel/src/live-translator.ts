/**
 * Translation client for the live transcript: a long-lived Port to the
 * background translator (the same pipeline, cache and provider as page
 * translation). Segments are requested by id; streamed partial translations
 * and final results update `translations` and fire the change listener.
 */

interface TranslateResultMessage {
  type: 'TR_TRANSLATE_RESULT';
  sessionId: string;
  results: Array<{ id: string; html: string }>;
}

interface TranslatePartialMessage {
  type: 'TR_TRANSLATE_PARTIAL';
  sessionId: string;
  id: string;
  html: string;
}

interface TranslateErrorMessage {
  type: 'TR_TRANSLATE_ERROR';
  sessionId: string;
  code: string;
  message: string;
  ids?: string[];
}

type Inbound = TranslateResultMessage | TranslatePartialMessage | TranslateErrorMessage;

const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeText = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

class LiveTranslator {
  readonly translations = new Map<string, string>();
  private readonly finals = new Set<string>();
  private readonly requested = new Map<string, string>();
  private port: chrome.runtime.Port | null = null;
  private sessionId = '';
  private disposed = false;

  constructor(
    private readonly onChange: () => void,
    private readonly onError: (message: string) => void,
  ) {}

  private ensurePort(): chrome.runtime.Port | null {
    if (this.disposed) return null;
    if (this.port) return this.port;
    try {
      const port = chrome.runtime.connect({ name: 'translate' });
      this.sessionId = `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      port.onMessage.addListener((raw: unknown) => this.handle(raw));
      port.onDisconnect.addListener(() => {
        if (this.port !== port) return;
        this.port = null;
        // The service worker restarted: anything without a final answer has
        // to be asked again on the next connection.
        const unfinished = [...this.requested].filter(([id]) => !this.finals.has(id));
        for (const [id] of unfinished) this.requested.delete(id);
        if (!this.disposed && unfinished.length > 0) {
          window.setTimeout(() => {
            for (const [id, text] of unfinished) this.translate(id, text);
          }, 300);
        }
      });
      this.port = port;
      return port;
    } catch {
      return null;
    }
  }

  private handle(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return;
    const message = raw as Inbound;
    if (message.sessionId !== this.sessionId) return;
    if (message.type === 'TR_TRANSLATE_PARTIAL') {
      if (this.finals.has(message.id)) return;
      this.translations.set(message.id, unescapeText(message.html ?? '').trim());
      this.onChange();
    } else if (message.type === 'TR_TRANSLATE_RESULT') {
      for (const result of message.results) {
        this.translations.set(result.id, unescapeText(result.html ?? '').trim());
        this.finals.add(result.id);
      }
      this.onChange();
    } else if (message.type === 'TR_TRANSLATE_ERROR') {
      // Let a later request for the same text try again.
      for (const id of message.ids ?? []) this.requested.delete(id);
      this.onError(`${message.code}: ${message.message}`);
    }
  }

  /** Ask for a translation once per id. `transient` skips the cache (live partials). */
  translate(id: string, text: string, options: { transient?: boolean } = {}): void {
    if (this.requested.has(id) || !text.trim()) return;
    const port = this.ensurePort();
    if (!port) return;
    this.requested.set(id, text);
    try {
      port.postMessage({
        type: 'TR_TRANSLATE_BATCH',
        sessionId: this.sessionId,
        units: [{ id, html: escapeText(text), ...(options.transient ? { transient: true } : {}) }],
        wantPartials: true,
      });
    } catch {
      this.requested.delete(id);
      this.port = null;
    }
  }

  /** Adopt an already-known translation (e.g. the preview of identical text). */
  adopt(id: string, translation: string): void {
    this.translations.set(id, translation);
    this.finals.add(id);
    this.requested.set(id, '');
  }

  isFinal(id: string): boolean {
    return this.finals.has(id);
  }

  dispose(): void {
    this.disposed = true;
    if (this.port) {
      try {
        this.port.postMessage({ type: 'TR_TRANSLATE_CANCEL', sessionId: this.sessionId });
        this.port.disconnect();
      } catch {
        // Port already gone.
      }
      this.port = null;
    }
  }
}

export { LiveTranslator };
