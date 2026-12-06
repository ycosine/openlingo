import { TARGET_ATTR } from './constants.js';

/**
 * Floating translation for a selection that doesn't map onto paragraph blocks
 * (a few words inside mixed markup). Lives in a shadow root so page CSS can't
 * restyle it, and carries TARGET_ATTR so the scanner / mutation observer treat
 * it as one of our own nodes.
 */

type BubbleUpdate =
  | { state: 'loading'; anchor: DOMRect | null }
  | { state: 'done'; text: string }
  | { state: 'error'; text: string };

const HOST_ID = 'openlingo-selection-bubble';
const MAX_WIDTH = 420;
const GAP = 8;

let host: HTMLElement | null = null;
let body: HTMLElement | null = null;

const unescapeEntities = (s: string): string =>
  s
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

const onPointerDown = (event: Event): void => {
  if (host && event.composedPath().includes(host)) return;
  hideSelectionBubble();
};

const onKeyDown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') hideSelectionBubble();
};

const hideSelectionBubble = (): void => {
  if (!host) return;
  host.remove();
  host = null;
  body = null;
  document.removeEventListener('mousedown', onPointerDown, true);
  document.removeEventListener('keydown', onKeyDown, true);
};

const mount = (anchor: DOMRect | null): void => {
  hideSelectionBubble();
  host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute(TARGET_ATTR, '1');
  const width = Math.min(MAX_WIDTH, window.innerWidth - 2 * GAP);
  const left = anchor
    ? Math.max(GAP, Math.min(anchor.left, window.innerWidth - width - GAP)) + window.scrollX
    : window.scrollX + (window.innerWidth - width) / 2;
  const top = anchor ? anchor.bottom + GAP + window.scrollY : window.scrollY + GAP * 2;
  host.style.cssText = `position:absolute;z-index:2147483646;left:${left}px;top:${top}px;max-width:${width}px;`;

  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    .bubble {
      font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", sans-serif;
      color: #15201F;
      background: #FBFAF6;
      border: 1px solid rgba(15, 79, 74, 0.18);
      border-radius: 10px;
      box-shadow: 0 8px 28px rgba(21, 32, 31, 0.16);
      padding: 10px 12px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      max-height: 50vh;
      overflow-y: auto;
    }
    .bubble.loading { color: #5E6B69; }
    .bubble.error { color: #9A3838; }
  `;
  body = document.createElement('div');
  body.className = 'bubble';
  root.append(style, body);
  document.documentElement.appendChild(host);

  document.addEventListener('mousedown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
};

const showSelectionBubble = (update: BubbleUpdate): void => {
  if (update.state === 'loading') {
    mount(update.anchor);
    if (body) {
      body.classList.add('loading');
      body.textContent = '…';
    }
    return;
  }
  // The user dismissed the bubble while the request was in flight.
  if (!body) return;
  body.classList.remove('loading');
  body.classList.toggle('error', update.state === 'error');
  body.textContent = update.state === 'done' ? unescapeEntities(update.text).trim() : update.text;
};

export { hideSelectionBubble, showSelectionBubble };
