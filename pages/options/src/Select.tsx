import * as RadixSelect from '@radix-ui/react-select';
import { ACCENT, BORDER, INK, INK_FAINT, INPUT_BORDER } from '@src/theme';
import type { CSSProperties } from 'react';

interface SelectOption {
  value: string;
  label: string;
  /** Optional secondary text shown greyed out after the label. */
  hint?: string;
}

const Chevron = () => (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

const Check = () => (
  <svg
    viewBox="0 0 24 24"
    width={15}
    height={15}
    fill="none"
    stroke="currentColor"
    strokeWidth={2.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true">
    <path d="M4 12 L10 18 L20 6" />
  </svg>
);

const triggerStyle: CSSProperties = {
  boxSizing: 'border-box',
  height: 40,
  padding: '0 10px 0 12px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  background: '#FFFFFF',
  border: `1px solid ${INPUT_BORDER}`,
  borderRadius: 8,
  fontFamily: 'inherit',
  fontSize: 14,
  color: INK,
  cursor: 'pointer',
  textAlign: 'left',
};

const Select = ({
  value,
  onChange,
  options,
  width,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: SelectOption[];
  /** Fixed trigger width; omit to fill the container. */
  width?: number;
  ariaLabel?: string;
}) => (
  <RadixSelect.Root value={value} onValueChange={onChange}>
    <RadixSelect.Trigger
      className="ol-select-trigger"
      aria-label={ariaLabel}
      style={{ ...triggerStyle, width: width ?? '100%' }}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
        <RadixSelect.Value />
      </span>
      <RadixSelect.Icon style={{ display: 'inline-flex', color: INK_FAINT, flexShrink: 0 }}>
        <Chevron />
      </RadixSelect.Icon>
    </RadixSelect.Trigger>
    <RadixSelect.Portal>
      <RadixSelect.Content
        position="popper"
        sideOffset={6}
        className="ol-select-content"
        style={{
          zIndex: 50,
          minWidth: 'var(--radix-select-trigger-width)',
          maxHeight: 'min(320px, var(--radix-select-content-available-height))',
          overflow: 'hidden',
          background: '#FFFFFF',
          border: `1px solid ${BORDER}`,
          borderRadius: 10,
          boxShadow: '0 12px 32px rgba(17,24,39,0.12), 0 2px 6px rgba(17,24,39,0.06)',
          fontFamily: '"Geist", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif',
        }}>
        <RadixSelect.Viewport style={{ padding: 4 }}>
          {options.map(o => (
            <RadixSelect.Item key={o.value} value={o.value} className="ol-select-item">
              <RadixSelect.ItemText>{o.label}</RadixSelect.ItemText>
              {o.hint && <span style={{ color: INK_FAINT, fontSize: 13 }}>{o.hint}</span>}
              <RadixSelect.ItemIndicator style={{ marginLeft: 'auto', display: 'inline-flex', color: ACCENT }}>
                <Check />
              </RadixSelect.ItemIndicator>
            </RadixSelect.Item>
          ))}
        </RadixSelect.Viewport>
      </RadixSelect.Content>
    </RadixSelect.Portal>
  </RadixSelect.Root>
);

export type { SelectOption };
export default Select;
