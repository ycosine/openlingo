import * as Popover from '@radix-ui/react-popover';
import { ACCENT, BORDER, INK, INK_FAINT, INK_SOFT } from '@src/theme';

interface HelpContent {
  title: string;
  steps: string[];
  link: { href: string; label: string };
}

/** A small "?" button that opens step-by-step help with a link out. */
const HelpPopover = ({ content }: { content: HelpContent }) => (
  <Popover.Root>
    <Popover.Trigger
      type="button"
      aria-label={content.title}
      className="ol-help-trigger"
      style={{
        width: 18,
        height: 18,
        padding: 0,
        borderRadius: 99,
        border: `1px solid ${BORDER}`,
        background: '#FFFFFF',
        color: INK_FAINT,
        fontFamily: 'inherit',
        fontSize: 11,
        fontWeight: 600,
        lineHeight: 1,
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        verticalAlign: 'middle',
      }}>
      ?
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="ol-select-content"
        style={{
          zIndex: 50,
          width: 300,
          padding: '14px 16px',
          background: '#FFFFFF',
          border: `1px solid ${BORDER}`,
          borderRadius: 10,
          boxShadow: '0 12px 32px rgba(17,24,39,0.12), 0 2px 6px rgba(17,24,39,0.06)',
          fontFamily: '"Geist", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif',
          color: INK,
        }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>{content.title}</div>
        <ol style={{ margin: '8px 0 12px', paddingLeft: 18, fontSize: 13, lineHeight: 1.55, color: INK_SOFT }}>
          {content.steps.map(step => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <a
          href={content.link.href}
          target="_blank"
          rel="noreferrer noopener"
          style={{ fontSize: 13, fontWeight: 500, color: ACCENT, textDecoration: 'none' }}>
          {content.link.label} →
        </a>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
);

export type { HelpContent };
export default HelpPopover;
