/**
 * Scanner unit tests — run with: pnpm -F @extension/content-script test
 * Uses happy-dom via vitest environment.
 * @vitest-environment happy-dom
 */
import {
  failsLinkDensityHeuristic,
  isInsideExcludedRegion,
  isMeaningfulText,
  isSemanticallyExcluded,
  isShortLabel,
  ScanTask,
  scanRoot,
  serializeUnitHtml,
  shouldSkipAsTargetLanguage,
  stripDiscardPlaceholders,
  textExcludingTargets,
} from './scanner.js';
import { afterEach, describe, expect, it } from 'vitest';

const mount = (html: string): HTMLElement => {
  document.body.innerHTML = html;
  return document.body;
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('isMeaningfulText', () => {
  it('rejects short and punctuation-only', () => {
    expect(isMeaningfulText('ab')).toBe(false);
    expect(isMeaningfulText('...')).toBe(false);
    expect(isMeaningfulText('1234')).toBe(false);
    expect(isMeaningfulText('Hello world')).toBe(true);
  });
});

describe('shouldSkipAsTargetLanguage', () => {
  it('skips heavy CJK when target is ZH', () => {
    expect(shouldSkipAsTargetLanguage('这是一段已经是中文的正文内容', 'ZH')).toBe(true);
    expect(shouldSkipAsTargetLanguage('This is clearly English body copy here', 'ZH')).toBe(false);
  });

  it('does not skip Latin-script text for Latin target languages', () => {
    expect(shouldSkipAsTargetLanguage('Bonjour, ceci est un paragraphe francais a traduire.', 'EN')).toBe(false);
  });
});

describe('isSemanticallyExcluded', () => {
  it('excludes nav, toolbar roles, and body-level header', () => {
    mount(`
      <nav id="n">Home</nav>
      <div id="tb" role="toolbar">Tools</div>
      <header id="site-header">Logo</header>
      <article>
        <header id="article-header">Title inside article</header>
        <p id="p">Body</p>
      </article>
    `);
    expect(isSemanticallyExcluded(document.getElementById('n')!)).toBe(true);
    expect(isSemanticallyExcluded(document.getElementById('tb')!)).toBe(true);
    expect(isSemanticallyExcluded(document.getElementById('site-header')!)).toBe(true);
    expect(isSemanticallyExcluded(document.getElementById('article-header')!)).toBe(false);
  });
});

describe('failsLinkDensityHeuristic', () => {
  it('flags menu-like link clusters', () => {
    mount(`
      <div id="menu"><a href="/a">Home</a> <a href="/b">About</a> <a href="/c">Contact</a></div>
      <p id="article">This is a longer news paragraph with only one <a href="/x">inline link</a> inside.</p>
    `);
    expect(failsLinkDensityHeuristic(document.getElementById('menu')!)).toBe(true);
    expect(failsLinkDensityHeuristic(document.getElementById('article')!)).toBe(false);
  });
});

describe('serializeUnitHtml', () => {
  it('keeps semantic inline tags and discards controls via placeholders', () => {
    mount(`
      <p id="p">Hello <strong>world</strong> <button>X</button> and <a href="/t?utm_source=x">link</a></p>
    `);
    const html = serializeUnitHtml(document.getElementById('p') as HTMLElement);
    expect(html).toContain('<strong>world</strong>');
    expect(html).toContain('<a href=');
    expect(html).toMatch(/⦃\d+⦄/);
    expect(stripDiscardPlaceholders(html)).not.toMatch(/⦃/);
    expect(html).not.toContain('<button');
  });
});

describe('textExcludingTargets', () => {
  it('ignores text inside our translation nodes', () => {
    mount(`
      <li id="li" data-immersive-source="1">Original item text here
        <span data-immersive-translated="1" class="immersive-translate-target">这里是译文</span>
      </li>
    `);
    const text = textExcludingTargets(document.getElementById('li')!);
    expect(text).toContain('Original item text here');
    expect(text).not.toContain('这里是译文');
  });
});

describe('orphaned translation cleanup on rescan', () => {
  it('removes an orphaned sibling target and does not leak it into the new unit', () => {
    // Simulates a re-render: the source <p> was re-created (marks lost) but the
    // old block translation survived as its next sibling.
    mount(`
      <div>
        <p id="p">A re-rendered paragraph with brand new text content to translate.</p>
        <span data-immersive-translated="1" class="immersive-translate-target">旧的译文残留在这里</span>
      </div>
    `);
    const { units } = scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 0 });
    const unit = units.find(u => u.el.id === 'p');
    expect(unit).toBeDefined();
    expect(unit!.html).not.toContain('旧的译文');
    expect(document.querySelector('[data-immersive-translated]')).toBeNull();
  });

  it('keeps a target still owned by a marked source', () => {
    mount(`
      <div>
        <p data-immersive-source="1" data-immersive-source-id="u0">Already translated paragraph stays.</p>
        <span data-immersive-translated="1" class="immersive-translate-target">已有译文</span>
        <p id="new">A newly added paragraph with enough text for translation.</p>
      </div>
    `);
    const { units } = scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 1 });
    expect(units.some(u => u.el.id === 'new')).toBe(true);
    // The owned translation (previous sibling is a marked source) survives.
    expect(document.querySelector('[data-immersive-translated]')).not.toBeNull();
  });
});

describe('scanRoot fixtures', () => {
  it('news article: paragraphs selected, nav and buttons not', () => {
    mount(`
      <nav><a href="/">Home</a><a href="/tech">Tech</a></nav>
      <header><a href="/">Site</a></header>
      <article>
        <h1>Big Story About Software</h1>
        <p>First paragraph of the news article with enough text to translate.</p>
        <p>Second paragraph continues the story with more meaningful content.</p>
        <div class="actions">
          <button>Share</button>
          <button>Save</button>
        </div>
      </article>
      <footer><a href="/privacy">Privacy</a></footer>
    `);
    const { units } = scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 0 });
    const texts = units.map(u => u.el.textContent?.trim() ?? '');
    expect(texts.some(t => t.includes('Big Story'))).toBe(true);
    expect(texts.some(t => t.includes('First paragraph'))).toBe(true);
    expect(texts.some(t => t.includes('Share'))).toBe(false);
    expect(texts.some(t => t.includes('Home'))).toBe(false);
    expect(texts.some(t => t.includes('Privacy'))).toBe(false);
  });

  it('GitHub-like issue: body text in, toolbar out', () => {
    mount(`
      <div role="toolbar" aria-label="actions">
        <button>Edit</button>
        <button>Close issue</button>
      </div>
      <div class="markdown-body">
        <p>I found a bug when clicking the submit button on the settings page.</p>
        <pre><code>const x = 1;</code></pre>
        <p>Please take a look at the stack trace above for more detail.</p>
      </div>
      <div role="navigation" class="sidebar">
        <a href="/issues">Issues</a>
        <a href="/pulls">Pull requests</a>
      </div>
    `);
    const { units } = scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 0 });
    const texts = units.map(u => u.el.textContent?.trim() ?? '');
    expect(texts.some(t => t.includes('I found a bug'))).toBe(true);
    expect(texts.some(t => t.includes('Please take a look'))).toBe(true);
    expect(texts.some(t => t.includes('Close issue'))).toBe(false);
    expect(texts.some(t => t.includes('Pull requests'))).toBe(false);
    // pre/code skipped
    expect(texts.some(t => t.includes('const x'))).toBe(false);
  });

  it('infinite-scroll list: cards with body paragraphs, not action rows', () => {
    mount(`
      <main>
        <article class="card">
          <h2>Post title number one is long enough</h2>
          <p>Summary text for the first card in an infinite scroll feed layout.</p>
          <div role="group">
            <button>Upvote</button>
            <button>Comment</button>
          </div>
        </article>
        <article class="card">
          <h2>Post title number two is also long enough</h2>
          <p>Summary text for the second card appearing after scroll load more.</p>
        </article>
      </main>
    `);
    const { units } = scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 0 });
    const texts = units.map(u => u.el.textContent?.trim() ?? '');
    expect(texts.filter(t => t.includes('Post title')).length).toBeGreaterThanOrEqual(2);
    expect(texts.some(t => t.includes('Summary text for the first'))).toBe(true);
    expect(texts.some(t => t.includes('Upvote'))).toBe(false);
  });

  it('does not treat a toolbar div of buttons as one unit', () => {
    mount(`
      <div id="toolbar">
        <button>Bold</button>
        <button>Italic</button>
        <span>Tools</span>
      </div>
      <p>A real paragraph that should still be collected for translation work.</p>
    `);
    const { units } = scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 0 });
    expect(units.every(u => u.el.id !== 'toolbar')).toBe(true);
    expect(units.some(u => (u.el.textContent ?? '').includes('real paragraph'))).toBe(true);
  });
});

const scanTexts = (opts: Partial<Parameters<typeof scanRoot>[1]> = {}): string[] =>
  scanRoot(document.body, { targetLang: 'ZH', nextUnitIndex: 0, ...opts }).units.map(
    u => u.el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
  );

describe('isShortLabel', () => {
  it('separates UI labels from prose', () => {
    expect(isShortLabel('Sign in')).toBe(true);
    expect(isShortLabel('Terms of Service')).toBe(true);
    expect(isShortLabel('产品中心')).toBe(true);
    expect(isShortLabel('Done.')).toBe(false);
    expect(isShortLabel('Researchers find a faster way to sort')).toBe(false);
    expect(isShortLabel('研究人员发现了一种更快的排序方法')).toBe(false);
  });
});

describe('navigation built without <nav>', () => {
  it('skips div menus named by class, even when items are not links', () => {
    mount(`
      <div class="top-navbar">
        <a href="/">Home</a><a href="/docs">Documentation</a><a href="/blog">Blog</a><a href="/pricing">Pricing</a>
      </div>
      <ul class="sidebar-menu">
        <li><a href="/a">Getting started</a></li>
        <li><a href="/b">Installing the command line tools on Linux</a></li>
      </ul>
      <div class="content has-sidebar">
        <p>The actual documentation paragraph that must be translated for the reader.</p>
      </div>
    `);
    const texts = scanTexts();
    expect(texts).toEqual(['The actual documentation paragraph that must be translated for the reader.']);
  });

  it('skips clickable labels and link clusters, keeps headline links and headings', () => {
    mount(`
      <div id="tabs"><div onclick="go()">Overview</div><div role="menuitem">Release notes</div></div>
      <div id="meta"><a href="/u">alice</a> | <a href="/t">3 hours ago</a> | <a href="/c">45 comments</a></div>
      <ul>
        <li><a href="/1">Researchers find a faster way to sort large arrays</a></li>
        <li><a href="/2">Why the new compiler release matters for everyone</a></li>
      </ul>
      <h2><a href="#install">Installation</a></h2>
      <a href="/card"><div id="card">Read the complete field report from our correspondents</div></a>
      <a href="/more"><div id="more">Read more</div></a>
    `);
    const texts = scanTexts();
    expect(texts).toContain('Researchers find a faster way to sort large arrays');
    expect(texts).toContain('Why the new compiler release matters for everyone');
    expect(texts).toContain('Installation');
    expect(texts).toContain('Read the complete field report from our correspondents');
    expect(texts.some(t => t.includes('Overview'))).toBe(false);
    expect(texts.some(t => t.includes('Release notes'))).toBe(false);
    expect(texts.some(t => t.includes('45 comments'))).toBe(false);
    expect(texts).not.toContain('Read more');
  });

  it('treats a section-wrapped site header with navigation as chrome', () => {
    mount(`
      <section>
        <header><div>Acme Cloud Platform for teams</div><nav><a href="/">Home</a></nav></header>
        <div><header><h2>Why teams choose this product</h2></header>
        <p>Body copy inside the section that should be translated as usual.</p></div>
      </section>
    `);
    const texts = scanTexts();
    expect(texts.some(t => t.includes('Acme Cloud'))).toBe(false);
    expect(texts).toContain('Why teams choose this product');
  });

  it('never translates inside editors', () => {
    mount(`
      <div contenteditable=""><p>Text the user is typing into a rich text editor.</p></div>
      <div contenteditable="true"><p>Another editor with some draft text inside.</p></div>
    `);
    expect(scanTexts()).toEqual([]);
  });
});

describe('isInsideExcludedRegion', () => {
  it('detects excluded ancestors for mid-tree scan roots', () => {
    mount(`
      <nav><div><ul id="dropdown"><li>Something long enough to translate here</li></ul></div></nav>
      <div contenteditable="true"><p id="typed">A paragraph being typed by the user</p></div>
      <main><div id="fresh"><p>Freshly loaded paragraph of real content.</p></div></main>
    `);
    const cache = new Map<Element, boolean>();
    expect(isInsideExcludedRegion(document.getElementById('dropdown')!, cache)).toBe(true);
    expect(isInsideExcludedRegion(document.getElementById('typed')!, cache)).toBe(true);
    expect(isInsideExcludedRegion(document.getElementById('fresh')!, cache)).toBe(false);
    expect(isInsideExcludedRegion(document.getElementById('dropdown')!, cache)).toBe(true);
  });
});

describe('ScanTask', () => {
  const paragraphs = (n: number): string =>
    Array.from({ length: n }, (_, i) => `<div><p>Paragraph number ${i} with enough words to translate.</p></div>`).join(
      '',
    );

  it('finds the same units in document order when run in slices', () => {
    mount(paragraphs(120));
    const whole = scanRoot(document.body, { nextUnitIndex: 0 }).units.map(u => u.el.textContent);
    document.querySelectorAll('[data-immersive-source]').forEach(el => {
      el.removeAttribute('data-immersive-source');
      el.removeAttribute('data-immersive-source-id');
    });

    const task = new ScanTask([document.body], { nextUnitIndex: 0 });
    const sliced: Array<string | null> = [];
    let runs = 0;
    while (!task.done) {
      sliced.push(...task.run(0).map(u => u.el.textContent));
      runs += 1;
    }
    expect(runs).toBeGreaterThan(1);
    expect(sliced).toEqual(whole);
    expect(task.found).toBe(120);
    expect(document.querySelectorAll('[data-immersive-source-id]').length).toBe(120);
  });

  it('reports hidden subtrees instead of scanning them', () => {
    mount(
      `<div id="panel" hidden><p>Hidden panel text that appears later on.</p></div><p>Visible paragraph of text here.</p>`,
    );
    const hidden: Element[] = [];
    const task = new ScanTask([document.body], { nextUnitIndex: 0, onHiddenSkip: el => hidden.push(el) });
    expect(task.run()).toHaveLength(1);
    expect(hidden.map(el => el.id)).toEqual(['panel']);
  });

  it('force + accept translate exactly what was pointed at, chrome included', () => {
    mount(`
      <nav><ul><li id="pick"><a href="/x">Pricing</a></li><li><a href="/y">Careers</a></li></ul></nav>
    `);
    const pick = document.getElementById('pick')!;
    expect(scanTexts()).toEqual([]);
    const task = new ScanTask([document.querySelector('nav')!], {
      nextUnitIndex: 0,
      force: true,
      accept: el => el === pick,
    });
    expect(task.run().map(u => u.el.id)).toEqual(['pick']);
  });
});
