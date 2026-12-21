const { createElement: h } = require('react')

/**
 * This plugin's glyph, taken from Lucide's `panel-left` (ISC), geometry unchanged: an 18×18 rounded square at
 * 3,3 with a divider at x=9. Lucide draws in ONE format -- the container carries `fill="none"` plus
 * `stroke="currentColor"` and the children carry no fill of their own, inheriting both.
 * https://lucide.dev/icons/panel-left
 */
export const bookGlyph = (size = 20) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>'

/**
 * The settings glyph, Material Symbols' `settings` (Apache-2.0), geometry unchanged: one filled shape
 * with the centre hole, so an icon-only header button reads as quiet as the text buttons beside it.
 * https://fonts.google.com/icons?selected=Material+Symbols+Outlined:settings
 */
export const gearGlyph = (size = 16) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 960 960" fill="currentColor">' +
  '<path d="M370 880l-16-128q-13-5-24.5-12T307 725l-119 50L78 585l103-78q-1-7-1-13.5V466q0-6.5 1-13.5L78 375l110-190 119 50q11-8 23-15t24-12l16-128h220l16 128q13 5 24.5 12t22.5 15l119-50 110 190-103 78q1 7 1 13.5V547q0 6.5-1 13.5l103 78-110 190-119-50q-11 8-23 15t-24 12l-16 128H370Zm112-260q58 0 99-41t41-99q0-58-41-99t-99-41q-59 0-99.5 41T342 480q0 58 40.5 99t99.5 41Z"/></svg>'

/**
 * The refresh glyph, Lucide's `rotate-cw` (ISC), drawn the same way as the book: stroke, no fill, so the two
 * line icons in the header read as one family.
 * https://lucide.dev/icons/rotate-cw
 */
export const refreshGlyph = (size = 14) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>'

/**
 * The delete glyph, Lucide's `trash-2` (ISC), drawn the same way as the other line icons: stroke, no fill.
 * https://lucide.dev/icons/trash-2
 */
export const trashGlyph = (size = 14) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' +
  size +
  '" height="' +
  size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/>' +
  '<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>' +
  '<path d="M10 11v6"/><path d="M14 11v6"/></svg>'

/**
 * Render a line icon. Separate from `Icon` on purpose: that one rewrites every fill to currentColor, which is
 * right for the filled-path icons it was written for and destroys a stroke icon -- fill="none" becomes a solid
 * block. This renderer touches nothing and lets the glyph's own attributes decide.
 */
export function LineIcon({ src, size = 16 }: { src: string; size?: number }) {
  return h('span', {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: size,
      height: size,
      flex: '0 0 auto',
    },
    dangerouslySetInnerHTML: { __html: String(src) },
  })
}
