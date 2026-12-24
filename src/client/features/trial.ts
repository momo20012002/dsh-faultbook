import { colors } from '../components.js'
import { styles } from '../style.js'
import { h } from '../h.ts'
import { matchLabel } from './format.ts'

export interface TrialItem {
  error?: string
  cause: string
  solution?: string[]
}

/** What one query returns, as the panel draws it. */
export interface Trial {
  hit?: boolean
  match?: string
  answers?: TrialItem[]
  suggested?: TrialItem[]
  proposed?: TrialItem[]
}

/**
 * What a trial lookup found, laid out as a result card rather than a log.
 *
 * One badge in the header says how the row was reached; the entries only carry what a reader judges: the
 * cause, then the numbered solution. A near miss and a waiting row say so in the header, never per entry.
 */
export function TrialResult({ trial, onClose }: { trial: Trial; onClose: () => void }) {
  const hit = trial.hit === true && Array.isArray(trial.answers) && trial.answers.length > 0
  const suggested = !hit && Array.isArray(trial.suggested) && trial.suggested.length > 0
  const proposed = !hit && !suggested && Array.isArray(trial.proposed) && trial.proposed.length > 0
  const badge = hit ? matchLabel(trial.match ?? 'none') : suggested ? '接近' : proposed ? '未确认' : '无命中'
  const solution = (list: string[], key: string) =>
    h(
      'ol',
      { style: { ...styles.solution, margin: '4px 0 0' } },
      (list || []).map((step: string, index: number) =>
        h(
          'li',
          { key: key + '-' + index, style: { ...styles.solutionRow, listStyle: 'none' } },
          h('span', { style: { color: colors.accent, fontWeight: 600, marginRight: 4 } }, `${index + 1}.`),
          h('span', { style: { minWidth: 0 } }, step),
        ),
      ),
    )
  const entries: unknown[] = []
  if (hit) {
    ;(trial.answers ?? []).forEach((entry, index: number) => {
      entries.push(
        h(
          'div',
          {
            key: 'e' + index,
            style:
              index === 0 ? undefined : { borderTop: '1px solid rgba(127,127,127,0.18)', marginTop: 8, paddingTop: 8 },
          },
          h('div', { style: { fontSize: 12, lineHeight: 1.5 } }, entry.cause),
          Array.isArray(entry.solution) && entry.solution.length > 0 ? solution(entry.solution, 'e' + index) : null,
        ),
      )
    })
  } else if (suggested) {
    entries.push(
      h('div', { key: 'lead', style: { ...styles.faint, marginBottom: 4 } }, '未精确命中，下列为措辞接近的条目'),
    )
    ;(trial.suggested ?? []).forEach((entry, index: number) => {
      entries.push(h('div', { key: 's' + index, style: { fontSize: 12, lineHeight: 1.6 } }, '· ', entry.cause))
    })
  } else if (proposed) {
    entries.push(
      h('div', { key: 'lead', style: { ...styles.faint, marginBottom: 4 } }, '暂无已确认答案，下列为未确认候选'),
    )
    ;(trial.proposed ?? []).forEach((entry, index: number) => {
      entries.push(
        h(
          'div',
          {
            key: 'p' + index,
            style:
              index === 0 ? undefined : { borderTop: '1px solid rgba(127,127,127,0.18)', marginTop: 8, paddingTop: 8 },
          },
          h('div', { style: { fontSize: 12, lineHeight: 1.5 } }, entry.cause),
          Array.isArray(entry.solution) && entry.solution.length > 0 ? solution(entry.solution, 'p' + index) : null,
        ),
      )
    })
  } else {
    entries.push(h('span', { key: 'none', style: styles.faint }, '无结果'))
  }
  return h(
    'div',
    {
      style: {
        border: `1px solid color-mix(in srgb, ${colors.accent} 26%, transparent)`,
        background: `color-mix(in srgb, ${colors.accent} 5%, transparent)`,
        borderRadius: 8,
        marginBottom: 6,
        overflow: 'hidden',
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '5px 8px',
          borderBottom: '1px solid rgba(127,127,127,0.18)',
        },
      },
      h('span', { style: { fontSize: 12, fontWeight: 600 } }, '查询结果'),
      h(
        'span',
        {
          style: {
            ...styles.pill,
            color: hit ? colors.accent : colors.faint,
            borderColor: hit ? colors.accent : undefined,
          },
        },
        badge,
      ),
      h('span', { style: { flex: 1 } }),
      h(
        'button',
        { style: { ...styles.btnSmall, padding: '0 6px' }, title: '收起预览，不清空输入', onClick: onClose },
        '收起',
      ),
    ),
    h('div', { style: { padding: '7px 8px', maxHeight: 220, overflow: 'auto' } }, entries),
  )
}
