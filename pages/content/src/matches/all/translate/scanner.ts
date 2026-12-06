import {
  BLOCK_TAGS,
  CHROME_NAME_LINK_DENSITY,
  CHROME_NAME_RE,
  EXCLUDE_ROLES,
  HARD_EXCLUDE_TAGS,
  INLINE_WHITELIST_TAGS,
  LABEL_MAX_CHARS,
  LABEL_MAX_CJK_CHARS,
  LABEL_MAX_WORDS,
  LINK_DENSITY_THRESHOLD,
  MIN_MEANINGFUL_LEN,
  SERIALIZE_KEEP_TAGS,
  SKIP_TAGS,
  SOURCE_ATTR,
  SOURCE_ID_ATTR,
  TARGET_ATTR,
  TARGET_CLASS,
  TARGET_LANG_RATIO,
} from './constants.js';
import type { PendingUnit, ScanOptions } from './types.js';

interface ScanResult {
  units: PendingUnit[];
  nextUnitIndex: number;
}

// ─── Visibility / text heuristics ───────────────────────────────────────────

const isHiddenStyle = (el: Element): boolean => {
  if ((el as HTMLElement).hidden) return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  // Prefer cheap attribute checks; computed style only when connected.
  if (!el.isConnected) return false;
  // checkVisibility is native and cheaper than materializing a computed style
  // declaration; it also accounts for hidden ancestors.
  const check = (el as HTMLElement & { checkVisibility?: (options?: object) => boolean }).checkVisibility;
  if (typeof check === 'function') {
    try {
      return !check.call(el, { visibilityProperty: true, checkVisibilityCSS: true });
    } catch {
      // fall through to computed style
    }
  }
  try {
    const cs = window.getComputedStyle(el as HTMLElement);
    if (cs.display === 'none' || cs.visibility === 'hidden') return true;
  } catch {
    // jsdom / detached edge cases
  }
  return false;
};

const isMeaningfulText = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed.length < MIN_MEANINGFUL_LEN) return false;
  if (/^[\d\s\p{P}\p{S}]+$/u.test(trimmed)) return false;
  return true;
};

/** Character-class maps for same-language skip (target already mostly that script). */
const SCRIPT_PATTERNS: Array<{ langs: string[]; re: RegExp }> = [
  { langs: ['ZH', 'ZH-CN', 'ZH-TW', 'ZH-HANS', 'ZH-HANT'], re: /[\u3400-\u9fff\uf900-\ufaff]/gu },
  { langs: ['JA'], re: /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/gu },
  { langs: ['KO'], re: /[\uac00-\ud7af\u1100-\u11ff]/gu },
  { langs: ['RU', 'UK', 'BG'], re: /[\u0400-\u04ff]/gu },
  { langs: ['AR', 'FA', 'UR'], re: /[\u0600-\u06ff]/gu },
];

const shouldSkipAsTargetLanguage = (text: string, targetLang?: string): boolean => {
  if (!targetLang) return false;
  const code = targetLang.toUpperCase().split(/[-_]/)[0];
  const full = targetLang.toUpperCase();
  const entry = SCRIPT_PATTERNS.find(p => p.langs.includes(full) || p.langs.includes(code));
  if (!entry) return false;
  const letters = text.replace(/\s+/g, '');
  if (letters.length < MIN_MEANINGFUL_LEN) return false;
  const matches = letters.match(entry.re);
  const ratio = (matches?.join('').length ?? 0) / letters.length;
  return ratio > TARGET_LANG_RATIO;
};

// ─── Semantic exclusion ─────────────────────────────────────────────────────

const hasAncestorTag = (el: Element, tags: ReadonlySet<string>): boolean => {
  let cur: Element | null = el.parentElement;
  while (cur && cur !== document.documentElement) {
    if (tags.has(cur.tagName)) return true;
    cur = cur.parentElement;
  }
  return false;
};

const CONTENT_ANCESTORS = new Set(['ARTICLE', 'MAIN']);
const SECTION_ANCESTORS = new Set(['SECTION']);

/**
 * A <header>/<footer> is page chrome unless it belongs to content: inside an
 * article/main it is the article's own header; inside a bare <section> it only
 * counts as content when it carries no navigation (many sites wrap the whole
 * page, site header included, in one <section>).
 */
const isChromeHeaderOrFooter = (el: Element): boolean => {
  if (hasAncestorTag(el, CONTENT_ANCESTORS)) return false;
  if (hasAncestorTag(el, SECTION_ANCESTORS)) return !!el.querySelector('nav, [role="navigation"]');
  return true;
};

const linkTextLength = (el: Element): number => {
  let total = 0;
  el.querySelectorAll('a').forEach(a => {
    total += (a.textContent ?? '').trim().length;
  });
  return total;
};

/**
 * Div-built navigation: no <nav>/role, but the class or id says what it is
 * (`navbar`, `sidebar-menu`, `breadcrumbs`, `site-footer` …). Names alone are
 * too weak — `has-sidebar` sits on page wrappers — so the element must also
 * look like chrome: no main content inside, and mostly links (or tiny).
 */
const looksLikeChromeByName = (el: Element): boolean => {
  if (el === document.body || el === document.documentElement) return false;
  const className = typeof el.className === 'string' ? el.className : '';
  if (!el.id && !className) return false;
  if (!CHROME_NAME_RE.test(`${el.id} ${className}`)) return false;
  if (el.querySelector('main, article, [role="main"], h1')) return false;
  const total = (el.textContent ?? '').trim().length;
  if (total === 0) return false;
  return linkTextLength(el) / total > CHROME_NAME_LINK_DENSITY;
};

const isEditable = (el: Element): boolean => {
  const v = el.getAttribute('contenteditable');
  return v !== null && v !== 'false';
};

/** True if this element (and its subtree) should be rejected by the scanner. */
const isSemanticallyExcluded = (el: Element): boolean => {
  const tag = el.tagName;

  if (HARD_EXCLUDE_TAGS.has(tag) || SKIP_TAGS.has(tag)) return true;

  if (tag === 'DIALOG' && !(el as HTMLDialogElement).open) return true;

  if (tag === 'NAV') return true;

  if ((tag === 'HEADER' || tag === 'FOOTER') && isChromeHeaderOrFooter(el)) return true;

  const role = (el.getAttribute('role') ?? '').toLowerCase().trim();
  if (role && EXCLUDE_ROLES.has(role)) return true;

  if (el.hasAttribute('aria-haspopup') && el.getAttribute('aria-haspopup') !== 'false') return true;

  if (isEditable(el)) return true;

  if (looksLikeChromeByName(el)) return true;

  return false;
};

/**
 * Incremental scans start from an arbitrary mutated node, so the exclusion of
 * its ancestors (a dropdown rendered inside <nav>, a paragraph typed into a
 * rich-text editor) has to be checked explicitly — the top-down walk never
 * passed through them.
 */
const isInsideExcludedRegion = (el: Element, cache?: Map<Element, boolean>): boolean => {
  const chain: Element[] = [];
  let excluded = false;
  let cur: Element | null = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const known = cache?.get(cur);
    if (known !== undefined) {
      excluded = known;
      break;
    }
    chain.push(cur);
    if (isSemanticallyExcluded(cur)) {
      excluded = true;
      break;
    }
    cur = cur.parentElement;
  }
  if (cache) for (const visited of chain) cache.set(visited, excluded);
  return excluded;
};

const hasSourceOrTargetMark = (el: Element): boolean => {
  if (el.hasAttribute(SOURCE_ATTR) || el.hasAttribute(TARGET_ATTR)) return true;
  if (el.classList?.contains(TARGET_CLASS)) return true;
  return false;
};

const hasRecordedAncestor = (el: Element): boolean => {
  let cur: Element | null = el.parentElement;
  while (cur) {
    if (cur.hasAttribute(SOURCE_ATTR)) return true;
    cur = cur.parentElement;
  }
  return false;
};

// ─── Orphaned translation cleanup ───────────────────────────────────────────

/**
 * A target node is owned while its source is still marked: block targets sit
 * right after their source, append-inside targets sit inside it. Anything else
 * is an orphan left behind by a re-render that replaced the source element.
 */
const isOrphanTarget = (t: Element): boolean => {
  if (t.parentElement?.hasAttribute(SOURCE_ATTR)) return false;
  if (t.previousElementSibling?.hasAttribute(SOURCE_ATTR)) return false;
  return true;
};

/**
 * Remove orphaned targets inside and immediately after a fresh candidate, so a
 * re-rendered paragraph is neither double-translated nor serialized with the
 * old translation's text mixed into the new unit.
 */
const sweepOrphanTargets = (el: HTMLElement): void => {
  if (el.querySelector(`[${TARGET_ATTR}]`)) {
    el.querySelectorAll(`[${TARGET_ATTR}]`).forEach(t => {
      if (isOrphanTarget(t)) t.remove();
    });
  }
  let next = el.nextElementSibling;
  while (next && next.hasAttribute(TARGET_ATTR)) {
    const cur = next;
    next = next.nextElementSibling;
    if (isOrphanTarget(cur)) cur.remove();
  }
};

/** textContent with our translation nodes excluded. */
const textExcludingTargets = (el: Element): string => {
  if (!el.querySelector(`[${TARGET_ATTR}]`)) return el.textContent ?? '';
  let out = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n = walker.nextNode();
  while (n) {
    if (!n.parentElement?.closest(`[${TARGET_ATTR}]`)) out += n.nodeValue ?? '';
    n = walker.nextNode();
  }
  return out;
};

// ─── Paragraph-block granularity ────────────────────────────────────────────

const isInlineOnlySubtree = (el: Element): boolean => {
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) return false;
    const childEl = child as Element;
    if (!INLINE_WHITELIST_TAGS.has(childEl.tagName)) return false;
    if (HARD_EXCLUDE_TAGS.has(childEl.tagName)) return false;
    if (SKIP_TAGS.has(childEl.tagName) && !SERIALIZE_KEEP_TAGS.has(childEl.tagName)) return false;
    if (!isInlineOnlySubtree(childEl)) return false;
  }
  return true;
};

// ─── Label / navigation heuristics ──────────────────────────────────────────

const CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const SENTENCE_END_RE = /[.!?。！？]$/;

/** UI-label sized text: "Sign in", "Pull requests", "Terms of Service". */
const isShortLabel = (raw: string): boolean => {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return true;
  if (SENTENCE_END_RE.test(text)) return false;
  if (CJK_RE.test(text)) return text.length <= LABEL_MAX_CJK_CHARS;
  return text.length <= LABEL_MAX_CHARS && text.split(' ').length <= LABEL_MAX_WORDS;
};

const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6';

/**
 * Navigation-like link cluster: the block is mostly link text AND every link
 * is label-sized (menus, breadcrumbs, tag lists, "12 comments | hide | share").
 * Link-only blocks with real sentences — headline lists, "related articles" —
 * are content and stay translatable. Headings are never treated as navigation.
 */
const failsLinkDensityHeuristic = (el: Element): boolean => {
  const total = (el.textContent ?? '').trim().length;
  if (total === 0) return false;
  if (el.closest(HEADING_SELECTOR)) return false;

  const wrappingLink = el.closest('a');
  if (wrappingLink) return isShortLabel(el.textContent ?? '');

  const links = Array.from(el.querySelectorAll('a'));
  if (links.length === 0) return false;
  let linkChars = 0;
  for (const a of links) linkChars += (a.textContent ?? '').trim().length;
  if (linkChars / total <= LINK_DENSITY_THRESHOLD) return false;
  return links.every(a => isShortLabel(a.textContent ?? ''));
};

const INTERACTIVE_SELECTOR = '[role="link"], [role="menuitem"], [role="option"], [onclick], summary';

/**
 * Clickable label that is not a link: JS-driven menu items, tabs, chips,
 * "Show more" toggles. Only label-sized text qualifies, so clickable cards
 * with real copy are still translated.
 */
const isInteractiveLabel = (el: HTMLElement, text: string): boolean => {
  if (!isShortLabel(text)) return false;
  if (el.closest(HEADING_SELECTOR)) return false;
  if (el.closest(INTERACTIVE_SELECTOR)) return true;
  if (!el.isConnected) return false;
  try {
    return window.getComputedStyle(el).cursor === 'pointer';
  } catch {
    return false;
  }
};

const isBlockCandidate = (el: HTMLElement): boolean => {
  if (BLOCK_TAGS.has(el.tagName)) return true;
  if (!el.isConnected) return false;
  try {
    const d = window.getComputedStyle(el).display;
    return d === 'block' || d === 'list-item' || d === 'flex' || d === 'grid' || d.startsWith('table');
  } catch {
    return false;
  }
};

// ─── Serialization whitelist ────────────────────────────────────────────────

const PLACEHOLDER_RE = /⦃(\d+)⦄/g;

/** Strip translation-side placeholders we injected for discarded nodes. */
const stripDiscardPlaceholders = (html: string): string => html.replace(PLACEHOLDER_RE, '');

const escapeText = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/**
 * Serialize a unit element into a clean HTML fragment for translation.
 * Keeps only SERIALIZE_KEEP_TAGS; other elements become ⦃n⦄ placeholders
 * that are stripped on result (default: discard non-text chrome).
 */
const serializeUnitHtml = (el: HTMLElement): string => {
  let discardIndex = 0;

  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return escapeText(node.textContent ?? '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const child = node as HTMLElement;
    const tag = child.tagName;

    if (tag === 'BR') return '<br>';

    if (SERIALIZE_KEEP_TAGS.has(tag)) {
      const lower = tag.toLowerCase();
      if (tag === 'A') {
        const href = child.getAttribute('href');
        const inner = Array.from(child.childNodes).map(walk).join('');
        if (href) return `<a href="${escapeAttr(href)}">${inner}</a>`;
        return inner;
      }
      const inner = Array.from(child.childNodes).map(walk).join('');
      return `<${lower}>${inner}</${lower}>`;
    }

    // Whitelisted inline wrappers that aren't in SERIALIZE_KEEP (e.g. span): unwrap children.
    if (INLINE_WHITELIST_TAGS.has(tag)) {
      return Array.from(child.childNodes).map(walk).join('');
    }

    // Non-whitelist: index placeholder; text inside is dropped from the send stream
    // (source stays on the page; translation only carries prose).
    const idx = discardIndex++;
    return `⦃${idx}⦄`;
  };

  return Array.from(el.childNodes).map(walk).join('').trim();
};

// ─── Scan ───────────────────────────────────────────────────────────────────

type RejectReason = 'hidden' | 'excluded';

const rejectReason = (el: HTMLElement, force: boolean): RejectReason | null => {
  if (hasSourceOrTargetMark(el)) return 'excluded';
  // An explicit selection overrides the "is this page chrome?" guesses; only
  // nodes that can never hold prose stay excluded.
  if (force ? SKIP_TAGS.has(el.tagName) && !HARD_EXCLUDE_TAGS.has(el.tagName) : isSemanticallyExcluded(el)) {
    return 'excluded';
  }
  // Hidden: skip for this pass but do NOT permanently mark — the caller is
  // told so it can re-scan when the element becomes visible.
  if (isHiddenStyle(el)) return 'hidden';
  return null;
};

const tryMakeUnit = (el: HTMLElement, opts: ScanOptions, units: PendingUnit[], counter: { next: number }): boolean => {
  if (hasRecordedAncestor(el)) return false;
  if (hasSourceOrTargetMark(el)) return false;
  if (!isInlineOnlySubtree(el)) return false;
  if (opts.accept && !opts.accept(el)) return false;

  // Kill leftovers from a previous render BEFORE serializing, otherwise the old
  // translation (a whitelisted <span>) gets unwrapped into the new unit's html.
  sweepOrphanTargets(el);

  const text = textExcludingTargets(el).trim();
  if (!isMeaningfulText(text)) return false;
  if (!opts.force) {
    if (failsLinkDensityHeuristic(el)) return false;
    if (isInteractiveLabel(el, text)) return false;
    if (shouldSkipAsTargetLanguage(text, opts.targetLang)) return false;
  }

  const html = serializeUnitHtml(el);
  const plain = stripDiscardPlaceholders(html)
    .replace(/<[^>]+>/g, '')
    .trim();
  if (!isMeaningfulText(plain)) return false;

  const id = `u${counter.next++}`;
  el.setAttribute(SOURCE_ATTR, '1');
  el.setAttribute(SOURCE_ID_ATTR, id);
  units.push({
    id,
    el,
    html,
    sourceText: text,
    placeholder: null,
    status: 'discovered',
    retries: 0,
    deadline: 0,
    distance: 0,
  });
  return true;
};

const rootElements = (root: ParentNode): HTMLElement[] => {
  if (root.nodeType === Node.ELEMENT_NODE) return [root as HTMLElement];
  if (root.nodeType === Node.DOCUMENT_NODE) {
    const body = (root as Document).body;
    return body ? [body] : [];
  }
  // Fragment / detached: walk element children
  return Array.from(root.childNodes).filter((n): n is HTMLElement => n.nodeType === Node.ELEMENT_NODE);
};

/** How many elements to visit between clock checks. */
const BUDGET_CHECK_EVERY = 16;

/**
 * A resumable depth-first scan. `run(budgetMs)` visits elements in document
 * order until the time budget is spent, so a large page is scanned across
 * several short tasks instead of one long main-thread block.
 *
 * For each block-like element: take it as a paragraph unit when its content is
 * inline-only, otherwise descend into its children. Bare inline leaves
 * (span/a hanging outside a paragraph) are not units.
 */
class ScanTask {
  private readonly stack: HTMLElement[] = [];
  private readonly counter: { next: number };
  private readonly opts: ScanOptions;
  private resumed = false;
  /** Units found so far across all `run` calls. */
  found = 0;

  constructor(roots: ParentNode[], opts: ScanOptions, counter?: { next: number }) {
    this.opts = opts;
    this.counter = counter ?? { next: opts.nextUnitIndex };
    const starts: HTMLElement[] = [];
    for (const root of roots) starts.push(...rootElements(root));
    for (let i = starts.length - 1; i >= 0; i -= 1) this.stack.push(starts[i]);
  }

  get done(): boolean {
    return this.stack.length === 0;
  }

  get nextUnitIndex(): number {
    return this.counter.next;
  }

  /** Drop all remaining work. */
  cancel(): void {
    this.stack.length = 0;
  }

  run(budgetMs = Number.POSITIVE_INFINITY): PendingUnit[] {
    const units: PendingUnit[] = [];
    const bounded = Number.isFinite(budgetMs);
    const startedAt = bounded ? performance.now() : 0;
    let visited = 0;

    while (this.stack.length > 0) {
      const el = this.stack.pop()!;
      // The page may have changed between slices.
      if (this.resumed && !el.isConnected) continue;
      this.visit(el, units);
      visited += 1;
      if (bounded && visited % BUDGET_CHECK_EVERY === 0 && performance.now() - startedAt >= budgetMs) break;
    }

    this.resumed = true;
    this.found += units.length;
    return units;
  }

  private visit(el: HTMLElement, units: PendingUnit[]): void {
    const reason = rejectReason(el, !!this.opts.force);
    if (reason) {
      if (reason === 'hidden') this.opts.onHiddenSkip?.(el);
      return;
    }

    if (el !== document.body && isBlockCandidate(el) && tryMakeUnit(el, this.opts, units, this.counter)) return;

    const children = el.children;
    for (let i = children.length - 1; i >= 0; i -= 1) this.stack.push(children[i] as HTMLElement);
  }
}

/**
 * Scan a root for translation units using semantic exclusion + paragraph-block
 * granularity + serialization whitelist.
 */
const scanRoot = (root: ParentNode, opts: ScanOptions): ScanResult => scanRoots([root], opts);

/** Synchronous scan of several roots (tests, small subtrees). */
const scanRoots = (roots: ParentNode[], opts: ScanOptions): ScanResult => {
  const task = new ScanTask(roots, opts);
  const units = task.run();
  return { units, nextUnitIndex: task.nextUnitIndex };
};

export {
  failsLinkDensityHeuristic,
  isBlockCandidate,
  isHiddenStyle,
  isInsideExcludedRegion,
  isInteractiveLabel,
  isMeaningfulText,
  isSemanticallyExcluded,
  isShortLabel,
  ScanTask,
  scanRoot,
  scanRoots,
  serializeUnitHtml,
  shouldSkipAsTargetLanguage,
  stripDiscardPlaceholders,
  sweepOrphanTargets,
  textExcludingTargets,
};
export type { ScanResult };
