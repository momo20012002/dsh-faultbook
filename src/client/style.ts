/**
 * Panel styles, kept in one place so the two lists and the form read the same.
 *
 * Type scale, five solution, one direction only: 11 meta (tags, counts, table heads, buttons inside a row) · 12
 * secondary (table cells, hints, inputs, solution, the folded-row sentence) · 13 base (page copy, form labels, a
 * main button) · 14 body and section (row triggers, section titles, KPI values) · 15 page title. A child never
 * reads larger than the title of the section it sits in; a size outside this set is a design decision, not a
 * local tweak, and test/type-scale.test.ts rejects it across `src/client` including `features/`.
 */
export const styles = {
  wrap: { padding: '10px 12px', font: '13px/1.6 system-ui, sans-serif', color: 'inherit' },
  row: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 },
  list: { margin: '0 0 12px', padding: 0, listStyle: 'none' },
  /**
   * Dense list row as a two-column table: the number in its own narrow column (centred against both
   * lines, like a table's row header), everything else in one content column so it starts on a single
   * straight edge. A hairline separator instead of a box keeps a narrow column readable.
   */
  item: {
    display: 'grid',
    gridTemplateColumns: '28px 1fr',
    alignItems: 'start',
    padding: '5px 0',
    borderBottom: '1px solid rgba(127,127,127,0.26)',
    cursor: 'pointer',
    outlineOffset: 2,
  },
  /**
   * Edit mode adds the tick column in front; the row is otherwise byte-for-byte the same.
   *
   * The tick column is 16 rather than the box's own 13: the row has no left padding, so a column as wide as
   * the box would glue it to the panel's edge. A little air on each side keeps it inside the row, while
   * keeping the box close to the number next to it.
   */
  itemEdit: {
    display: 'grid',
    gridTemplateColumns: '16px 28px 1fr',
    alignItems: 'start',
    padding: '5px 0',
    borderBottom: '1px solid rgba(127,127,127,0.26)',
    cursor: 'pointer',
    outlineOffset: 2,
  },
  /**
   * The solution are what a reader copies out and runs, so they read as commands: monospace, a hair
   * smaller, and set off by a faint rule on the left instead of blending into the prose above.
   */
  solution: {
    margin: '2px 0 0',
    padding: 0,
    listStyle: 'none' as const,
    fontFamily: 'ui-monospace, Consolas, monospace',
    fontSize: 12,
    lineHeight: 1.7,
  },
  /**
   * One numbered line, indented so a step that wraps lines up under its own first word instead of running back
   * beneath the number: the number is drawn in the left padding, and the text starts where that padding ends.
   * The two figures are one measure -- `1.` plus the 4px gap -- so changing the font size keeps them in step,
   * and a list whose numbers reach two digits just gets one extra character of overhang nobody notices.
   */
  solutionRow: {
    paddingLeft: '1.6em',
    textIndent: '-1.6em',
  },
  /** A field that lives inside a bordered table cell: no box of its own, or the frame doubles up. */
  fieldBare: {
    width: '100%',
    boxSizing: 'border-box' as const,
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    // The caret is the text colour, not a host variable: a focused box with an invisible caret reads as "this
    // field does not take input", and that is exactly the report this line answers. `currentColor` cannot be
    // invisible while the text is readable.
    caretColor: 'currentColor' as const,
    padding: '2px 0',
    fontSize: 12,
    fontFamily: 'ui-monospace, Consolas, monospace',
  },
  /**
   * The open row is a small field table, the way a database browser shows one record. A real table, not a
   * grid dressed up as one: the browser draws the frame and the rules from border-collapse, so the row heights
   * and column edges come out even without hand-tuning them.
   */
  table: { width: '100%', borderCollapse: 'collapse' as const, marginTop: 6, fontSize: 12 },
  tableHead: {
    textAlign: 'left' as const,
    verticalAlign: 'top' as const,
    whiteSpace: 'nowrap' as const,
    width: 64,
    padding: '4px 6px',
    fontSize: 11,
    fontWeight: 400,
    border: '1px solid rgba(127,127,127,0.3)',
    background: 'rgba(127,127,127,0.08)',
    opacity: 0.85,
  },
  tableCell: {
    verticalAlign: 'top' as const,
    padding: '4px 6px',
    minWidth: 0,
    lineHeight: 1.5,
    border: '1px solid rgba(127,127,127,0.3)',
    wordBreak: 'break-word' as const,
  },
  cell: { minWidth: 0 },
  /** The tick that selects a row for the bulk removal; its click never toggles the row. */
  check: { margin: 0, cursor: 'pointer', accentColor: 'currentColor' },
  /**
   * The same error in the expanded card. The collapsed row must clip to keep the list scannable, but the
   * card exists to be read: every wording the row holds is shown, one per line, no ellipsis.
   */
  chipFull: {
    fontFamily: 'ui-monospace, Consolas, monospace',
    fontSize: 14,
    fontWeight: 600,
    color: 'inherit',
    display: 'block' as const,
    maxWidth: '100%',
    whiteSpace: 'pre-wrap' as const,
    wordBreak: 'break-all' as const,
    lineHeight: 1.45,
  },
  /** The cause is the second thing a reader needs, so it keeps full contrast and a tight line. */
  note: { fontSize: 12, margin: '2px 0 0', lineHeight: 1.5 },
  /**
   * A small rounded tag for the entry's 分类, sitting after the code. Bordered rather than filled, so it
   * reads as a label on the code instead of a second value competing with it.
   */
  pill: {
    display: 'inline-block',
    padding: '0 7px',
    borderRadius: 999,
    flex: '0 0 auto',
    border: '1px solid rgba(127,127,127,0.45)',
    fontSize: 11,
    lineHeight: '17px',
    opacity: 0.8,
    whiteSpace: 'nowrap' as const,
  },
  /**
   * The folded list's state row: a dashed rule marks the top of the folded area, and the sentence sits in
   * it at the size of the list's own text, so the block reads as the list being away rather than as a gap.
   * The line box is kept short and the bottom padding is zero, because the divider under it brings eight:
   * both sides then measure eight, and the block stays one tight line.
   */
  collapsed: {
    padding: '8px 0 0',
    marginBottom: 0,
    textAlign: 'center' as const,
    borderTop: '1px dashed rgba(127,127,127,0.4)',
    fontSize: 12,
    lineHeight: 1.3,
    opacity: 0.72,
    cursor: 'pointer',
  },
  /** The solid rule that closes a section, so the next one starts on a visible line. */
  divider: { height: 1, background: 'rgba(127,127,127,0.25)', margin: '8px 0' },
  /** The same number, as the row's only fold control: a button with the look of a table's row header. */
  indexBtn: {
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    // Same gutter as the plain span had: 8px between the number and the code. A button resets padding, so it
    // has to be restored by hand or the number sits flush against the code.
    padding: '0 8px 0 0',
    margin: 0,
    width: '100%',
    boxSizing: 'border-box' as const,
    fontSize: 12,
    opacity: 0.75,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '20px',
    textAlign: 'right',
    fontFamily: 'inherit',
  },
  faint: { fontSize: 11, opacity: 0.7 },
  btn: {
    padding: '3px 8px',
    borderRadius: 5,
    border: '1px solid rgba(127,127,127,0.45)',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    fontSize: 13,
  },
  /** The same control one step down: a button that lives inside a row, beside that row's text. */
  btnSmall: {
    padding: '2px 6px',
    borderRadius: 5,
    border: '1px solid rgba(127,127,127,0.45)',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    fontSize: 11,
  },
  /**
   * A control that reads as part of the small line it sits in: same size as that line's words, no box. A box
   * drawn between a label and its rule cuts the line into three pieces, and the "the box is bigger than the
   * text" effect is what makes a divider look uneven. The colour carries it instead of a an underline: what it
   * does is throw something away, so it takes the panel's own danger colour, which nothing else on this line
   * uses. It keeps the pointer cursor and the hover title.
   */
  btnText: {
    padding: 0,
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 11,
    // The same box the words beside it get (see `smallLine`): a control drawn from a button's own default
    // line box sits several pixels above the text, and the rule between them then reads as a broken line.
    lineHeight: '14px',
  },
  /**
   * One small line of text with a rule through it: a label, an optional control, then the rule fills the rest.
   * Everything in it shares one line box, so the words, the control and the rule share one middle.
   */
  smallLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
    lineHeight: '14px',
    margin: '4px 0 3px',
  },
  /** Removing a row is destructive: a filled red button is the cue, and the hover text says what goes. */
  danger: {
    padding: '3px 8px',
    borderRadius: 5,
    border: '1px solid #e5484d',
    background: '#e5484d',
    color: '#fff',
    cursor: 'pointer',
  },
  input: {
    width: '100%',
    boxSizing: 'border-box' as const,
    padding: '4px 6px',
    borderRadius: 5,
    border: '1px solid rgba(127,127,127,0.45)',
    background: 'transparent',
    color: 'inherit',
    // Same rule as `fieldBare`: the caret follows the text colour these boxes already paint, never a host
    // variable that could resolve to something invisible on this surface. A focused field with no visible
    // caret reads as "this box does not take input", which is the report both lines answer.
    caretColor: 'currentColor' as const,
  },
  block: { marginBottom: 6 },
  err: { color: '#e5484d', marginBottom: 6 },
}
