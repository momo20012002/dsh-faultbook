import { LineIcon } from './icons.js'
export /**
 * Style atoms and the shared pieces this panel is built from: LineIcon, Btn, Segmented.
 *
 * Shared with the sibling panel in the same sidebar, so
 * they read as one product: the same surface radii, the same control heights, the same tokens.
 * Every colour here comes from the shell (var(--dsw-alias-*)) rather than a literal, so the panel
 * follows the theme instead of freezing one palette; only the primary and destructive fills are fixed,
 * because a filled button has to read the same in light and dark.
 */
const { createElement: h, useEffect, useRef, useState } = require('react')

export const ACTION_PRIMARY = '#4f6ef7'

export const ACTION_DANGER = '#e5484d'

export const colors = {
  fg: 'var(--dsw-alias-label-primary, #e6e6e6)',
  muted: 'var(--dsw-alias-label-secondary, rgba(148,148,160,.9))',
  faint: 'var(--dsw-alias-label-tertiary, rgba(148,148,160,.7))',
  border: 'var(--dsw-alias-border-l1, rgba(148,148,160,.18))',
  bg: 'var(--dsw-alias-bg-layer-2, rgba(148,148,160,.05))',
  /**
   * The card surface, thinned so the panel's frosted backdrop shows through it.
   *
   * A card is a place to group rows, not a second wall: over a background image an opaque card reads as a
   * hole cut in the panel. Mixed against transparent, the same layer colour keeps the grouping on both themes
   * and stays see-through.
   */
  surface: 'color-mix(in srgb, var(--dsw-alias-bg-layer-2, #22242e) 58%, transparent)',
  bg2: 'var(--dsw-alias-bg-layer-1, rgba(148,148,160,.03))',
  accent: ACTION_PRIMARY,
  ok: 'var(--dsw-alias-state-success-primary, #2f9e44)',
  danger: 'var(--dsw-alias-state-error-primary, #e5484d)',
  solid: 'var(--dsw-alias-bg-layer-3, #1d1f28)',
  /**
   * The floating sheet: a menu or the settings panel, thinned just enough that the blurred rows behind it stay
   * a hint of colour. Nearly opaque on purpose -- a sheet has to be read, so it is never as clear as a card.
   */
  sheet: 'color-mix(in srgb, var(--dsw-alias-bg-layer-3, #1d1f28) 92%, transparent)',
  accentSoft: 'color-mix(in srgb, var(--dsw-alias-brand-primary, #4f6ef7) 16%, transparent)',
}

/** A row of controls; the panel's one horizontal rhythm. */
export const row = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }

/** A quiet field label that stays visible after the field has text (a placeholder cannot do that). */
export const label = { fontSize: 12, color: colors.muted, flex: '0 0 auto' }

export const field = {
  flex: 1,
  minWidth: 0,
  background: colors.bg2,
  color: colors.fg,
  // Text fields paint their caret in their own text colour; a host variable here could resolve to something
  // that does not read against this surface.
  caretColor: 'currentColor' as const,
  border: `1px solid ${colors.border}`,
  borderRadius: 8,
  padding: '6px 10px',
  fontSize: 12,
  fontFamily: 'ui-monospace, Consolas, "Courier New", monospace',
}

/** The surface a detail block sits on: the doc's rounded card, in the shell's own colours. */
export const card = {
  background: colors.surface,
  border: `1px solid ${colors.border}`,
  borderRadius: 10,
  padding: 10,
  marginBottom: 12,
}

export const btnBase = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  borderRadius: 8,
  padding: '6px 12px',
  lineHeight: 1,
  cursor: 'pointer',
  border: '1px solid transparent',
  whiteSpace: 'nowrap',
  font: 'inherit',
}

/** Two weights only: a main action reads at 13, one that lives inside a row sits a step down at 11. */
export const btnPrimary = { ...btnBase, fontSize: 13, background: ACTION_PRIMARY, color: '#fff' }

export const btnSecondary = {
  ...btnBase,
  fontSize: 11,
  border: `1px solid ${colors.border}`,
  color: colors.fg,
  background: 'transparent',
}

export const btnGhost = { ...btnBase, fontSize: 11, color: colors.muted, background: 'transparent' }

export const btnDangerSolid = { ...btnBase, fontSize: 13, background: ACTION_DANGER, color: '#fff' }

export function Btn({
  children,
  icon,
  primary,
  secondary,
  dangerSolid,
  ghost,
  disabled,
  onClick,
  style,
  title,
}: {
  children?: unknown
  icon?: string
  primary?: boolean
  secondary?: boolean
  dangerSolid?: boolean
  ghost?: boolean
  disabled?: boolean
  onClick?: () => void
  style?: Record<string, unknown>
  title?: string
}) {
  const base = primary ? btnPrimary : dangerSolid ? btnDangerSolid : ghost ? btnGhost : btnSecondary
  return h(
    'button',
    {
      style: {
        ...base,
        ...(secondary ? btnSecondary : undefined),
        ...style,
        ...(disabled ? { opacity: 0.5, cursor: 'not-allowed' } : undefined),
      },
      disabled,
      onClick,
      title,
    },
    icon ? h(LineIcon, { src: icon, size: 15 }) : null,
    children,
  )
}

/**
 * The label of a button that swaps between two states, at one width for both.
 *
 * The wider wording is laid out in the button's own grid cell and hidden with `visibility`, which still counts
 * towards the size: 清空 becomes 确认清空 without shoving 批量起草 along the row. A fixed pixel width was the
 * alternative, and it breaks on the first font change. Give the button `display: 'inline-grid'` for this to
 * take effect — both spans then sit in the same cell.
 */
export function swapLabel(label: string, widest: string) {
  return [
    h('span', { 'aria-hidden': true, style: { gridArea: '1 / 1', visibility: 'hidden' } }, widest),
    h('span', { style: { gridArea: '1 / 1' } }, label),
  ]
}
