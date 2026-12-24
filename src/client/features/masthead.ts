import { styles } from '../style.js'
import { colors, Btn } from '../components.js'
import { LineIcon, bookGlyph, gearGlyph, refreshGlyph } from '../icons.js'
import { h } from '../h.ts'

export interface MastheadProps {
  refreshing: boolean
  onRefresh: () => void
  settingsOpen: boolean
  onToggleSettings: () => void
  gearRef: { current?: unknown }
}

/** Title row: glyph, name, refresh, and the settings gear. */
export function Masthead(props: MastheadProps) {
  const { refreshing, onRefresh, settingsOpen, onToggleSettings, gearRef } = props
  return h(
    'div',
    { style: styles.row },
    h(LineIcon, { src: bookGlyph(20), size: 20 }),
    h(
      'div',
      {
        style: {
          flex: 1,
          minWidth: 0,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          fontSize: 15,
          fontWeight: 600,
          whiteSpace: 'nowrap',
        },
      },
      '故障手册',
    ),
    // The glyph turns while the read is out: the sheet is already showing the old rows, so without something
    // moving the press has no reply at all and reads as a button that does nothing. The spinner sits on the
    // glyph alone — the label stays put — and it is not disabled, so a press always answers.
    h('style', null, '@keyframes fb-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}'),
    h(
      Btn,
      {
        icon: refreshGlyph(15),
        ghost: true,
        style: {
          padding: '4px 8px',
          ...(refreshing ? { color: colors.accent } : undefined),
        },
        onClick: onRefresh,
      },
      refreshing ? '刷新中…' : '刷新',
    ),
    h(
      'button',
      {
        ref: gearRef,
        style: {
          ...styles.btn,
          position: 'relative',
          border: '1px solid transparent',
          background: 'transparent',
          color: settingsOpen ? colors.accent : colors.muted,
          display: 'inline-flex',
          alignItems: 'center',
          padding: '3px 5px',
        },
        title: '设置',
        'aria-label': '设置',
        'aria-haspopup': 'dialog',
        'aria-expanded': settingsOpen,
        onClick: onToggleSettings,
      },
      h(LineIcon, { src: gearGlyph(14), size: 14 }),
    ),
  )
}
