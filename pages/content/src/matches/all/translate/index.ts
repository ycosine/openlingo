import {
  MAX_HIDDEN_TRACKED,
  MUTATION_DEBOUNCE_MS,
  SCAN_FIRST_SLICE_MS,
  SCAN_SLICE_MS,
  SOURCE_ATTR,
  SOURCE_ID_ATTR,
  TARGET_ATTR,
  TARGET_CLASS,
} from './constants.js';
import { clearAllMarks, ensureStyle, removeAttachedTargets, updateTranslationFont } from './renderer.js';
import { isBlockCandidate, isHiddenStyle, isInsideExcludedRegion, ScanTask, textExcludingTargets } from './scanner.js';
import { TranslateScheduler } from './scheduler.js';
import { hideSelectionBubble, showSelectionBubble } from './selection-bubble.js';
import { TranslateTransport } from './transport.js';
import { DEFAULT_PAGE_TRANSLATION_FONT, translationSettingsStorage } from '@extension/storage';
import type { PageStatus, PendingUnit, ScanOptions, TransportInbound } from './types.js';
import type { PageTranslationFontType, TranslationSettingsType } from '@extension/storage';

/** `selection`: only what the user right-clicked; the page is not watched. */
type SessionScope = 'page' | 'selection';

const session = {
  status: 'idle' as PageStatus,
  scope: 'page' as SessionScope,
  sessionId: '' as string,
  errorMessage: '' as string,
  targetLang: '' as string,
  pageTranslationFont: DEFAULT_PAGE_TRANSLATION_FONT as PageTranslationFontType,
  /** Shared by every scan so unit ids stay unique across concurrent tasks. */
  unitCounter: { next: 0 },
  mutationObserver: null as MutationObserver | null,
  mutationTimer: 0 as number,
  pendingScanRoots: new Set<Element>(),
  // Marked sources whose content the page rewrote (re-render / recycled
  // virtual-list row) — their translation is stale and must be redone.
  pendingDirtySources: new Set<HTMLElement>(),
  /** Subtrees skipped only for being hidden; re-checked when attributes flip. */
  hiddenSkipped: new Set<HTMLElement>(),
  visibilityDirty: false,
  /** Id of the selection-bubble request in flight, if any. */
  bubbleUnitId: '' as string,
  bubbleCounter: 0,
};

const transport = new TranslateTransport();
const scheduler = new TranslateScheduler();
let settingsSubscribed = false;

const newSessionId = (): string => `s${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const isActive = (): boolean => session.status === 'translated' || session.status === 'translating';

const isOwnMutationNode = (node: Node): boolean => {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  const el = node as Element;
  if (el.hasAttribute(TARGET_ATTR) || el.classList?.contains(TARGET_CLASS)) return true;
  if (el.closest?.(`[${TARGET_ATTR}="1"]`)) return true;
  return false;
};

// ─── Time-sliced scanning ───────────────────────────────────────────────────

interface QueuedScan {
  task: ScanTask;
  resolve: (found: number) => void;
}

const scanQueue: QueuedScan[] = [];
let scanPumpHandle = 0;

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

const scheduleScanPump = (): void => {
  if (scanPumpHandle || scanQueue.length === 0) return;
  const w = window as IdleWindow;
  const run = (): void => {
    scanPumpHandle = 0;
    pumpScans(SCAN_SLICE_MS);
  };
  // Idle time when the page has it; the timeout keeps progress steady when it doesn't.
  scanPumpHandle = w.requestIdleCallback ? w.requestIdleCallback(run, { timeout: 120 }) : window.setTimeout(run, 16);
};

const cancelScanPump = (): void => {
  if (scanPumpHandle) {
    const w = window as IdleWindow;
    if (w.cancelIdleCallback) w.cancelIdleCallback(scanPumpHandle);
    else window.clearTimeout(scanPumpHandle);
    scanPumpHandle = 0;
  }
  for (const queued of scanQueue.splice(0)) {
    queued.task.cancel();
    queued.resolve(queued.task.found);
  }
};

/** Run queued scans for at most `budgetMs`, handing units to the scheduler as they are found. */
const pumpScans = (budgetMs: number): void => {
  const startedAt = performance.now();
  while (scanQueue.length > 0) {
    const remaining = budgetMs - (performance.now() - startedAt);
    if (remaining <= 0) break;
    const queued = scanQueue[0];
    const units = queued.task.run(remaining);
    if (units.length > 0) scheduler.addUnits(units);
    if (!queued.task.done) break;
    scanQueue.shift();
    queued.resolve(queued.task.found);
  }
  scheduleScanPump();
};

const onHiddenSkip = (el: HTMLElement): void => {
  if (session.hiddenSkipped.size < MAX_HIDDEN_TRACKED) session.hiddenSkipped.add(el);
};

const scanOptions = (): ScanOptions => ({
  targetLang: session.targetLang || undefined,
  nextUnitIndex: session.unitCounter.next,
  onHiddenSkip,
});

/** Queue a scan; resolves with the number of units it found once it finishes. */
const scanAsync = (roots: ParentNode[], firstSliceMs = 0): Promise<number> =>
  new Promise(resolve => {
    scanQueue.push({ task: new ScanTask(roots, scanOptions(), session.unitCounter), resolve });
    if (firstSliceMs > 0) pumpScans(firstSliceMs);
    else scheduleScanPump();
  });

// ─── Dynamic content ────────────────────────────────────────────────────────

/**
 * Invalidate dirty sources: if the text actually changed, drop the unit and its
 * stale translation, unmark the element, and queue it for a fresh scan.
 * Unchanged text (cosmetic DOM shuffle) keeps the existing translation.
 */
const processDirtySources = (): void => {
  const dirty = [...session.pendingDirtySources];
  session.pendingDirtySources.clear();
  for (const src of dirty) {
    const id = src.getAttribute(SOURCE_ID_ATTR);
    if (!src.isConnected) {
      if (id) scheduler.removeUnit(id);
      continue;
    }
    const unit = id ? scheduler.unitMap.get(id) : undefined;
    if (unit && textExcludingTargets(src).trim() === unit.sourceText) continue;
    if (id) scheduler.removeUnit(id);
    removeAttachedTargets(src);
    src.removeAttribute(SOURCE_ATTR);
    src.removeAttribute(SOURCE_ID_ATTR);
    session.pendingScanRoots.add(src);
  }
};

/** Attribute flips can only matter for subtrees we skipped as hidden: re-check
 *  exactly those instead of re-scanning whatever element changed its class. */
const processRevealed = (): void => {
  if (!session.visibilityDirty) return;
  session.visibilityDirty = false;
  for (const el of [...session.hiddenSkipped]) {
    if (!el.isConnected) {
      session.hiddenSkipped.delete(el);
    } else if (!isHiddenStyle(el)) {
      session.hiddenSkipped.delete(el);
      session.pendingScanRoots.add(el);
    }
  }
};

/** Keep only the outermost roots — scanning an ancestor covers its descendants. */
const outermostRoots = (roots: Element[]): Element[] => {
  const set = new Set(roots);
  return roots.filter(root => {
    let cur = root.parentElement;
    while (cur) {
      if (set.has(cur)) return false;
      cur = cur.parentElement;
    }
    return true;
  });
};

const flushPendingScans = (): void => {
  session.mutationTimer = 0;
  if (!isActive() || session.scope !== 'page') {
    session.pendingDirtySources.clear();
    session.pendingScanRoots.clear();
    return;
  }

  processDirtySources();
  processRevealed();

  const roots = [...session.pendingScanRoots];
  session.pendingScanRoots.clear();
  if (roots.length === 0) return;

  // The walk starts mid-tree, so ancestors (nav, editors, …) are checked here.
  const exclusionCache = new Map<Element, boolean>();
  const live = outermostRoots(roots.filter(r => r.isConnected)).filter(
    root => !isInsideExcludedRegion(root, exclusionCache),
  );
  if (live.length === 0) return;

  void scanAsync(live);
};

const scheduleMutationFlush = (): void => {
  if (session.mutationTimer) return;
  session.mutationTimer = window.setTimeout(flushPendingScans, MUTATION_DEBOUNCE_MS);
};

const queueScanTarget = (el: Element): void => {
  if (isOwnMutationNode(el)) return;
  if (el.hasAttribute(SOURCE_ATTR)) return;
  session.pendingScanRoots.add(el);
  scheduleMutationFlush();
};

const queueDirtySource = (src: HTMLElement): void => {
  session.pendingDirtySources.add(src);
  scheduleMutationFlush();
};

/** Marked source containing this node, or null when unrelated / inside our own target. */
const findContainingSource = (node: Node): HTMLElement | null => {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el) return null;
  return el.closest(`[${SOURCE_ATTR}="1"]`) as HTMLElement | null;
};

const startMutationObserver = (): void => {
  if (session.mutationObserver) return;
  const obs = new MutationObserver(records => {
    if (!isActive()) return;

    for (const rec of records) {
      // Mutations inside one of our translation nodes (placeholder insert /
      // swap) are our own writes — never trigger scans from them.
      const recEl = rec.target.nodeType === Node.ELEMENT_NODE ? (rec.target as Element) : rec.target.parentElement;
      if (recEl?.closest(`[${TARGET_ATTR}="1"]`)) continue;

      if (rec.type === 'characterData') {
        const src = findContainingSource(rec.target);
        if (src) queueDirtySource(src);
        else if (rec.target.parentElement) queueScanTarget(rec.target.parentElement);
        continue;
      }

      if (rec.type === 'childList') {
        const foreignAdded = Array.from(rec.addedNodes).filter(n => !isOwnMutationNode(n));
        const foreignRemoved = Array.from(rec.removedNodes).filter(n => !isOwnMutationNode(n));
        // Only our own placeholder/translation churn — ignore.
        if (foreignAdded.length === 0 && foreignRemoved.length === 0) continue;

        const src = findContainingSource(rec.target);
        if (src) {
          // Page rewrote content inside a translated unit (recycled row).
          queueDirtySource(src);
          continue;
        }
        for (const node of foreignAdded) {
          if (node.nodeType === Node.ELEMENT_NODE) queueScanTarget(node as Element);
          else if (node.parentElement) queueScanTarget(node.parentElement);
        }
        // Pure removal can leave the parent as a fresh paragraph candidate.
        if (foreignAdded.length === 0 && recEl) queueScanTarget(recEl);
        continue;
      }

      // attributes: a class/style/hidden flip may reveal content that was
      // skipped as hidden. Pages flip classes constantly (hover, animation,
      // players), so this only raises a flag — see processRevealed.
      if (session.hiddenSkipped.size > 0 && !session.visibilityDirty) {
        session.visibilityDirty = true;
        scheduleMutationFlush();
      }
    }
  });
  obs.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'open'],
  });
  session.mutationObserver = obs;
};

const stopMutationObserver = (): void => {
  if (session.mutationObserver) {
    session.mutationObserver.disconnect();
    session.mutationObserver = null;
  }
  if (session.mutationTimer) {
    window.clearTimeout(session.mutationTimer);
    session.mutationTimer = 0;
  }
  session.pendingScanRoots.clear();
  session.pendingDirtySources.clear();
  session.hiddenSkipped.clear();
  session.visibilityDirty = false;
};

const onTransportMessage = (msg: TransportInbound): void => {
  if (msg.type === 'TR_TRANSLATE_RESULT') {
    if (session.bubbleUnitId && msg.sessionId === session.sessionId) {
      const hit = msg.results.find(r => r.id === session.bubbleUnitId);
      if (hit) {
        session.bubbleUnitId = '';
        showSelectionBubble({ state: 'done', text: hit.html });
      }
    }
    scheduler.handleResult(msg);
    if (session.status === 'translating') {
      session.status = 'translated';
    }
    return;
  }
  if (msg.type === 'TR_TRANSLATE_ERROR') {
    if (
      session.bubbleUnitId &&
      msg.sessionId === session.sessionId &&
      (!msg.ids || msg.ids.includes(session.bubbleUnitId))
    ) {
      session.bubbleUnitId = '';
      showSelectionBubble({ state: 'error', text: msg.message });
    }
    scheduler.handleError(msg);
    return;
  }
  if (msg.type === 'TR_TRANSLATE_BACKOFF') {
    if (msg.sessionId === session.sessionId) {
      scheduler.handleBackoff(msg.extendMs);
    }
  }
};

const applyTranslationSettings = (settings: TranslationSettingsType): void => {
  session.targetLang = settings.targetLang;
  session.pageTranslationFont = settings.pageTranslationFont;
  updateTranslationFont(settings.pageTranslationFont);
};

/** Open the transport + scheduler for a new session. No-op when one is running. */
const openSession = async (scope: SessionScope): Promise<void> => {
  if (session.status !== 'idle') return;

  try {
    applyTranslationSettings(await translationSettingsStorage.get());
  } catch {
    session.targetLang = '';
    session.pageTranslationFont = DEFAULT_PAGE_TRANSLATION_FONT;
  }
  if (session.status !== 'idle') return;
  ensureStyle(session.pageTranslationFont);

  session.sessionId = newSessionId();
  session.status = 'translating';
  session.scope = scope;
  session.errorMessage = '';

  transport.connect({
    onMessage: onTransportMessage,
    onDisconnect: () => scheduler.handleDisconnect(),
  });

  scheduler.start(session.sessionId, transport, {
    onFirstResult: () => {
      if (session.status === 'translating') session.status = 'translated';
    },
    onFatalError: (code, message) => {
      session.errorMessage = `${code}: ${message}`;
      if (scheduler.doneCount === 0 && session.scope === 'page') session.status = 'idle';
    },
  });
};

const startTranslate = async (): Promise<{ ok: true } | { ok: false; message: string }> => {
  // A selection-only session is upgraded in place; its translations stay.
  if (session.status !== 'idle' && session.scope === 'page') return { ok: true };

  await openSession('page');
  session.scope = 'page';
  const sessionId = session.sessionId;

  // P4: observe dynamic content immediately, not after first batch lands.
  startMutationObserver();

  // The first slice runs right now so on-screen text is queued within this
  // task; the rest of the document is scanned in idle slices.
  const found = await scanAsync([document.body], SCAN_FIRST_SLICE_MS);
  if (session.sessionId !== sessionId) return { ok: true };
  if (found === 0 && scheduler.unitMap.size === 0) {
    stopTranslate();
    return { ok: false, message: 'No translatable content found on this page' };
  }

  return { ok: true };
};

// ─── Selection translation (context menu) ───────────────────────────────────

const nearestBlock = (node: Node): HTMLElement | null => {
  let el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  while (el && el !== document.body && !isBlockCandidate(el)) el = el.parentElement;
  return el;
};

/**
 * Translate only what the user selected. Paragraphs touched by the selection
 * get a normal bilingual translation below them; when the selection doesn't
 * map onto paragraph blocks (a few words inside mixed markup) the selected
 * text is translated into a small bubble instead.
 */
const translateSelection = async (
  fallbackText: string,
): Promise<{ ok: true; units: number } | { ok: false; message: string }> => {
  const selection = window.getSelection();
  const range = selection && selection.rangeCount > 0 && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  const selectedText = (selection?.toString() || fallbackText || '').trim();
  if (!selectedText) return { ok: false, message: 'Select some text first' };

  await openSession('selection');

  let units: PendingUnit[] = [];
  let alreadyTranslated = false;
  const root = range ? nearestBlock(range.commonAncestorContainer) : null;
  if (range && root) {
    const intersects = (el: Element): boolean => {
      try {
        return range.intersectsNode(el);
      } catch {
        return false;
      }
    };
    alreadyTranslated =
      !!root.closest(`[${SOURCE_ATTR}="1"]`) ||
      Array.from(root.querySelectorAll(`[${SOURCE_ATTR}="1"]`)).some(intersects);
    const task = new ScanTask(
      [root],
      { ...scanOptions(), onHiddenSkip: undefined, force: true, accept: intersects },
      session.unitCounter,
    );
    units = task.run();
  }

  if (units.length > 0) {
    scheduler.addUnits(units, { immediate: true });
    return { ok: true, units: units.length };
  }
  if (alreadyTranslated) return { ok: true, units: 0 };

  // Nothing block-shaped under the selection: translate the raw text.
  const rect = range?.getBoundingClientRect();
  session.bubbleCounter += 1;
  session.bubbleUnitId = `sel${session.bubbleCounter}`;
  showSelectionBubble({ state: 'loading', anchor: rect && rect.width + rect.height > 0 ? rect : null });
  transport.sendBatch(session.sessionId, [
    { id: session.bubbleUnitId, html: selectedText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') },
  ]);
  return { ok: true, units: 0 };
};

const stopTranslate = (): void => {
  hideSelectionBubble();
  if (session.status === 'idle' && scheduler.unitMap.size === 0) return;
  if (session.sessionId) {
    transport.sendCancel(session.sessionId);
  }
  cancelScanPump();
  stopMutationObserver();
  transport.disconnect();
  scheduler.clear();
  clearAllMarks();
  session.unitCounter.next = 0;
  session.status = 'idle';
  session.scope = 'page';
  session.sessionId = '';
  session.errorMessage = '';
  session.bubbleUnitId = '';
};

export const initImmersiveTranslate = (): void => {
  if (!settingsSubscribed) {
    settingsSubscribed = true;
    void translationSettingsStorage.get().then(applyTranslationSettings);
    translationSettingsStorage.subscribe(() => {
      const settings = translationSettingsStorage.getSnapshot();
      if (settings) applyTranslationSettings(settings);
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object' || !('type' in msg)) return;

    if (msg.type === 'TR_PAGE_TRANSLATE') {
      void startTranslate().then(r => sendResponse(r));
      return true;
    }
    if (msg.type === 'TR_PAGE_RESTORE') {
      stopTranslate();
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'TR_SELECTION_TRANSLATE') {
      void translateSelection(typeof msg.text === 'string' ? msg.text : '').then(r => sendResponse(r));
      return true;
    }
    if (msg.type === 'TR_PAGE_TOGGLE') {
      if (session.status !== 'idle' && session.scope === 'page') {
        stopTranslate();
        sendResponse({ ok: true });
        return;
      }
      void startTranslate().then(r => sendResponse(r));
      return true;
    }
    if (msg.type === 'TR_PAGE_STATE') {
      sendResponse({
        // A selection-only session leaves the page itself untranslated.
        status: session.scope === 'selection' ? 'idle' : session.status,
        hasSelectionTranslation: session.scope === 'selection' && session.status !== 'idle',
        error: session.errorMessage,
        pendingCount: scheduler.pendingCount,
        failedCount: scheduler.failedCount,
      });
      return;
    }
    // Legacy: results may still arrive via sendMessage during transition;
    // Port is the primary channel after P3.
    if (
      msg.type === 'TR_TRANSLATE_RESULT' ||
      msg.type === 'TR_TRANSLATE_ERROR' ||
      msg.type === 'TR_TRANSLATE_BACKOFF'
    ) {
      onTransportMessage(msg as TransportInbound);
      return;
    }
    return;
  });
};
