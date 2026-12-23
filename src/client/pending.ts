/**
 * The waiting half of the panel: conclusions a human still has to confirm, with their own page, filter
 * and bulk save. Split out of panel.ts once both halves had grown their own copy of the same controls.
 */
import { styles } from './style.js'
import { colors } from './components.js'
import { notices } from './notice.js'
import { collectWaiting } from './collect.js'
import { filterScopeOf, parseFilter } from '../domain/filter.ts'
import { WAITING } from '../domain/state.ts'
import { setPrefs } from './prefs.js'
import { Switch } from './features/settings.js'
import { sectionHeader, headerBtn } from './features/section-header.js'
import { usePagedList } from './paged.js'
import { ListRow, Pager } from './entry-views.js'
import { addedStepsOf, scopeOf, useCardCache, usePrefs } from './panel-shared.js'
import type { Entry } from './panel-shared.js'
import type { PendingProps } from './pending-model.js'
import { pendingCall, autoSaveBatch } from './pending-model.js'
import { messageOf } from '../domain/error.ts'
import { callDiscard, callConfirm, callList } from './client-api.js'
const { createElement: h, useCallback, useEffect, useRef, useState } = require('react')

export function Pending(props: PendingProps) {
  const scope = scopeOf(props)
  const prefs = usePrefs()
  // The panel hands down the folder it is reading, and nothing else is kept: both halves point at one table.
  const workspace = scope.workspace || (props && props.workspace) || ''
  const call = useCallback(pendingCall(props), [props && props.workspace, scope.workspace, scope.sessionId])
  /** The one filter box also narrows this list: the panel passes down what the reader set, field included. */
  const parsed = parseFilter(props && props.filter)
  const query = {
    text: parsed.text,
    tags: parsed.tags,
    scope: filterScopeOf(props && props.filterScope),
    // This list is the confirmed-proposal half only: a draft with no answer is not something to confirm.
    stage: 'confirm' as const,
  }
  // The same paged list the fault list uses: the ask, the debounce, the page reset and the refresh counter
  // are one implementation in `paged.ts`, not two that drift.
  const list = usePagedList({
    call,
    query,
    state: WAITING,
    pageSize: prefs.pageSize,
    guard: () => (workspace || scope.sessionId ? null : ''),
    refreshSeq: Number(props && props.refreshSeq) || 0,
  })
  /**
   * The list is the confirmed-proposal half only: a row with no answer is a draft, and a draft belongs to the
   * miss side until someone fills the answer in. It is not something a person can confirm here.
   */
  const rows = list.rows
  const total = list.total
  const all = list.all
  const page = list.page
  const pages = list.pages
  const setPage = list.setPage
  const reload = list.reload
  // This section has no banner of its own: what it fails at is shown at the top of the panel, through onError.
  const reportError = (props && props.onError) || (() => {})
  const setError = useCallback(
    (message: string) => {
      reportError(message)
    },
    [reportError],
  )
  /**
   * The section folds like the list under it. Until the reader touches it, being open follows the rows:
   * a waiting row is what needs a human, an empty section should not spend the panel on an empty sentence.
   */
  const [openChoice, setOpenChoice] = useState(null as boolean | null)
  const open = openChoice ?? all > 0
  /** A bulk write is in flight: the button must not fire twice. */
  const [saving, setSaving] = useState(false)
  /** Ticking is the deliberate step, so the buttons act on the ticks and nothing else. */
  const [editing, setEditing] = useState(false)
  const [picked, setPicked] = useState(() => new Set<number>())
  /** The waiting list can hold a confirmed row's increment; its delete needs a second press. */
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  // A different selection is a different decision: the second press must not carry over.
  useEffect(() => {
    setConfirmingDelete(false)
  }, [picked])
  const [expanded, setExpanded] = useState(() => new Set<number>())
  const { details, loadDetail, refreshCards, forgetCards, clearCards } = useCardCache(call, rows, setError)
  // A write from the panel's one editor lands in this list too. The page is re-read through `refreshSeq`, and
  // the cards are dropped so an expanded row cannot keep showing the text that was just replaced.
  const seq = Number(props && props.refreshSeq) || 0
  useEffect(() => {
    clearCards()
  }, [seq, clearCards])
  const toggleOpen = (id: number) => {
    const opening = !expanded.has(id)
    setExpanded((prev: Set<number>) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    if (opening) void loadDetail(id)
  }
  const togglePick = (id: number) => {
    const next = new Set(picked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setPicked(next)
  }

  /**
   * Throw one row's waiting increment away, from the row itself.
   *
   * Same endpoint as the bulk bar (`reject`), and the same effect: the waiting increment is gone and the row
   * stays exactly as it was -- only a person's confirm writes anything into the answer. The row leaves the
   * queue when it was waiting only for this increment, and stays when it was never confirmed anyway.
   */
  const discardOne = async (id: number) => {
    try {
      const result = await callDiscard(call, [id], 'reject')
      const rejected = Array.isArray(result?.rejected) && result.rejected.includes(id)
      setPicked((prev: Set<number>) => {
        if (!prev.has(id)) return prev
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setEditing(false)
      await reload()
      forgetCards([id])
      // The heading above counts the pending rows, so it has to be told one is gone.
      if (props && typeof props.onSaved === 'function') props.onSaved([id])
      notices.say(
        rejected ? { text: '这段改动已被采纳，无法忽略', tone: 'warning' as const } : { text: '已忽略这段改动' },
      )
    } catch (e: unknown) {
      setError(messageOf(e))
    }
  }

  /**
   * Delete the ticked rows.
   *
   * Ticking is for throwing conclusions away; writing them in is what 保存 does, for the whole section. A
   * second button that also wrote would make two paths do one job, and the reader would have to work out
   * which one took the rest of the list with it.
   */
  const removePicked = async () => {
    const ids = [...picked]
    if (ids.length === 0) return
    try {
      const result = await callDiscard(call, ids, 'reject')
      const rejected = Array.isArray(result?.rejected) ? result.rejected.length : 0
      setPicked(new Set())
      setEditing(false)
      setConfirmingDelete(false)
      await reload()
      forgetCards(ids)
      // The heading above counts the pending rows, so it has to be told they are gone.
      if (props && typeof props.onSaved === 'function') props.onSaved(ids)
      notices.say({
        text:
          rejected > 0
            ? `已忽略 ${ids.length - rejected} 条；${rejected} 条已被采纳，未忽略`
            : `已忽略 ${ids.length} 条待审核建议`,
        ...(rejected > 0 ? { tone: 'warning' as const } : {}),
      })
    } catch (e: unknown) {
      setError(messageOf(e))
    }
  }

  /**
   * Write every pending conclusion into the fault book, and say so in the shell's banner.
   *
   * The banner is where this panel reports transient outcomes: a bulk write that quietly happened, or a
   * press with nothing to write, both need an answer. The count is taken before the awaits, because
   * `rows` is replaced by the reload.
   * @param auto - true when the automatic threshold asked for it rather than the reader.
   */
  const save = async (auto = false) => {
    // A press that lands while a write is in flight has to say so: a silent return looked exactly like a dead
    // button, which is what a reader reported. Reporting costs one sentence; staying quiet cost a bug hunt.
    if (saving) {
      notices.say({ text: '正在保存，请稍候', tone: 'warning' })
      return
    }
    setSaving(true)
    try {
      // 保存 acts on everything waiting, not on what the filter left on screen: it is the one way a batch
      // becomes part of the book, and it must not quietly skip the rows a filter put out of view. The list
      // arrives a page at a time, so it is walked to the end first -- one request would have written ten of
      // a fifteen-row batch and called it done.
      const waiting = await collectWaiting((payload) => callList(call, payload as Record<string, unknown>))
      const batch = autoSaveBatch(waiting, auto)
      const heldBack = waiting.length - batch.length
      if (batch.length === 0) {
        if (heldBack > 0) {
          notices.say({
            text: `${heldBack} 条已撤回，需手动保存后才能恢复为已确认结论`,
            tone: 'warning',
          })
        }
        await reload()
        return
      }
      // One request for the batch: the host writes them in a single transaction, so ten rows cost one flush
      // rather than ten, and the panel does not sit through ten round trips.
      const result = await callConfirm(
        call,
        batch.map((row: Entry) => Number(row.id)),
      )
      const refused = Array.isArray(result?.skipped) ? result.skipped.length : 0
      const confirmed = Array.isArray(result?.confirmed) ? result.confirmed.map(Number) : []
      const skipped = refused + heldBack
      const saved = batch.length - refused
      await reload()
      // A saved row is no longer waiting: a tick left on it would keep saying 已选 1 条 beside an empty list and
      // point 删除 at a row that is already in the book. Drop the ticks that were written, keep any still waiting.
      setPicked((prev: Set<number>) => {
        if (prev.size === 0) return prev
        const next = new Set([...prev].filter((id) => !confirmed.includes(id)))
        return next.size === prev.size ? prev : next
      })
      // Confirming writes the waiting solution into the confirmed row: its cached card is stale.
      await refreshCards(batch.map((row: Entry) => Number(row.id)))
      if (props && typeof props.onSaved === 'function') props.onSaved(batch.map((row: Entry) => Number(row.id)))
      if (skipped > 0) {
        // Two different reasons a row stayed, and they are not the same sentence: a row refused for a missing
        // field is the reader's to fix, while one held back because it is withdrawn is waiting for a press that
        // only they can make. Naming both as "缺解决方案或标签" would send them to edit rows that are complete.
        const parts = [
          refused > 0 ? `${refused} 条缺解决方案或标签` : '',
          heldBack > 0 ? `${heldBack} 条已撤回，需手动保存才能恢复` : '',
        ].filter((part) => part !== '')
        notices.say({
          text: saved === 0 ? `${parts.join('；')}，均未写入` : `${saved} 条已保存；${parts.join('；')}`,
          tone: 'warning',
        })
      } else {
        notices.say({ text: auto ? `已自动保存 ${saved} 条到故障手册` : `已保存 ${saved} 条到故障手册` })
      }
    } catch (e: unknown) {
      setError(messageOf(e))
    } finally {
      setSaving(false)
    }
  }

  // The narrowing itself ran on the host, so these rows are already what the box asked for.
  const shown = rows
  const filtering = query.text !== '' || query.tags.length > 0

  /**
   * The automatic write: once that many rows are waiting, they go in without a press.
   *
   * It fires once per batch -- the same pile must not write itself again after a failed pass -- and never
   * while a write is already running, so a list that reloads under it cannot start a second one.
   */
  const autoFiredAt = useRef(0)
  const autoAt = prefs.autoSaveOn ? prefs.autoSaveAt : 0
  // The waiting list emptied under edit mode -- every row was saved, discarded or withdrawn. A tick bar beside
  // an empty list has no rows to act on and 编辑 is gone with the rows, so there would be no way out of it.
  useEffect(() => {
    if (all !== 0 || !editing) return
    setEditing(false)
    setPicked(new Set())
    setConfirmingDelete(false)
  }, [all, editing])
  /** The automatic write has to say what it is doing, so the toolbar reports the same state. */
  useEffect(() => {
    if (autoAt <= 0 || all < autoAt || saving) return
    if (autoFiredAt.current === all) return
    autoFiredAt.current = all
    void save(true)
  }, [all, autoAt, saving])
  // The same page size and the same pager as the list below: a section that grows without limit pushes the
  // fault list out of view, and a person reviewing a batch reads it in pages, not in a scroll bar.
  const pageCount = pages
  const current = page
  const paged = shown

  // The section folds like the list under it. An empty or filtered-out one still says so in the same shape
  // — dashed rule, centred line — because a bare heading with nothing under it reads as a rendering fault
  // rather than as "nothing is waiting".
  // The heading only counts rows that carry an answer: a draft is not something to confirm here, and the
  // word 待确认 is kept for the rows a person can actually decide. Saying "有答案" beside it is the same fact
  // twice -- the read already excludes the rows without solution.
  const count = filtering ? `${total} / ${all} 条` : `${all} 条`
  const folded = all > 0 && !open
  // The tick bar stands for the whole of edit mode: ticking rows changes what its buttons can do, never
  // where they sit. Zero ticks draw the same controls, greyed -- a bar that first appears on the first tick
  // moves the button out from under the pointer at the moment the reader reaches for it.
  const none = picked.size === 0
  const resting = (inert: boolean) => (inert ? { opacity: 0.5, cursor: 'not-allowed' as const } : undefined)
  return h(
    'div',
    {},
    sectionHeader({
      title: '待审核建议',
      open,
      onToggle: () => setOpenChoice(!open),
      toggleTitle: '模型提出的新结论，由你确认后写入故障手册',
      count,
      actions: [
        // Ticking a row is how a conclusion is judged: the actions live in the bar above the list, so a row
        // never carries a button that could be hit by accident while reading it.
        all > 0
          ? h(
              'button',
              {
                key: 'edit',
                style: headerBtn,
                title: editing ? '取消选择' : '选择要确认或丢弃的条目',
                onClick: () => {
                  setEditing((v: boolean) => !v)
                  setPicked(new Set())
                },
              },
              editing ? '取消' : '编辑',
            )
          : null,
        // Both stay in place on an empty section: the save button greys out rather than disappearing, and
        // auto-write is a standing setting the reader may want to turn on before the first proposal arrives.
        // The press comes first and the setting after it: 保存 is what this line is for, and the switch is a
        // preference about when it happens by itself.
        h(
          'button',
          {
            key: 'save',
            style: {
              ...headerBtn,
              ...(saving || all === 0 ? { opacity: 0.5, cursor: 'not-allowed' } : undefined),
            },
            title: '把待审核建议写进故障手册',
            // Nothing to write: the button says so by being disabled instead of answering with a warning.
            disabled: saving || all === 0,
            onClick: () => {
              void save()
            },
          },
          '保存',
        ),
        h(
          'span',
          { key: 'autosave', style: { display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 4 } },
          // The same word the settings row uses: one feature, one name.
          h('span', { style: styles.faint }, '自动保存'),
          h(Switch, {
            on: prefs.autoSaveOn,
            title: prefs.autoSaveOn ? `已开启 · 达到 ${prefs.autoSaveAt} 条时自动保存` : `已关闭 · 点击开启`,
            onClick: () => setPrefs({ autoSaveOn: !prefs.autoSaveOn }),
          }),
        ),
      ],
      // Nothing waiting: no list to fold and no explanation to unfold. The heading says zero and the
      // section stays one line.
      // No banner here: the panel shows every failure once, at the top.
    }),
    // The action bar for the ticks: it stands for the whole of edit mode. Folded, it goes with the list -- it
    // belongs to the rows being picked, not to the heading -- while the ticks themselves stay in state and
    // come back untouched when the section is opened again.
    !folded && editing
      ? h(
          'div',
          {},
          h(
            'div',
            { style: styles.row },
            h('span', { style: styles.faint }, `已选 ${picked.size} 条`),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                style: { ...styles.btn, ...resting(none) },
                disabled: none,
                title: none ? '未勾选条目' : '清空已勾选的条目',
                onClick: () => {
                  setPicked(new Set())
                  setConfirmingDelete(false)
                },
              },
              '取消选择',
            ),
            h(
              'button',
              {
                style: { ...styles.danger, ...resting(none) },
                disabled: none,
                title: none
                  ? '未勾选条目'
                  : confirmingDelete
                    ? '取消忽略，回到待审核建议'
                    : '忽略选中的待确认内容（已确认的条目只拒绝这次新增）',
                onClick: () => setConfirmingDelete((v: boolean) => !v),
              },
              confirmingDelete ? '取消' : '忽略',
            ),
            // The second click is the confirmation. Nothing stores a reason for a removal, and a choice that changes
            // nothing on disk would be a fake one — so the panel asks once more instead of pretending to record why.
            confirmingDelete && !none
              ? h(
                  'button',
                  {
                    style: styles.danger,
                    title: `忽略这 ${picked.size} 条待确认内容；已确认的条目不会被删除`,
                    onClick: () => {
                      void removePicked()
                    },
                  },
                  `确认忽略 ${picked.size} 条`,
                )
              : null,
          ),
        )
      : null,
    // Folded, the heading keeps the count and the chevron and nothing else: the rows, their empty states and
    // the "no match" line all belong to the body, so none of them is drawn.
    folded
      ? null
      : all === 0
        ? open
          ? h('div', { style: { fontSize: 11, color: colors.muted, padding: '2px 0' } }, '暂无待审核建议')
          : null
        : shown.length === 0
          ? h('div', { style: { ...styles.collapsed, cursor: 'default' } }, '没有匹配的条目')
          : h(
              'ul',
              {
                // The heading and its rows are one block: a hairline of the row's own weight separates them,
                // so the title reads as a head rather than as the first row.
                style: {
                  ...styles.list,
                  marginTop: 4,
                  // A single page closes on the block divider, which brings its own 8px top margin: left in
                  // place, the row would sit 18px above that line and 10px below the hairline. Pulled back,
                  // the divider lands where the row's own rule would have been, so the row reads like every
                  // other row in the panel. With pages the last row keeps its rule and the margin stays.
                  marginBottom: pageCount <= 1 ? -8 : 4,
                  borderTop: '1px solid rgba(127,127,127,0.26)',
                },
              },
              paged.map((e: Entry, i: number) => {
                const openRow = expanded.has(e.id)
                // The card is warmed for the page on load, so the collapsed line can say how much of a proposal
                // is new without a read of its own. Until the card lands the row simply shows no marker.
                const card = details.get(e.id)
                const addedSolution = card ? addedStepsOf(card.solution, card.proposal).length : 0
                return h(ListRow, {
                  key: e.id,
                  entry: e,
                  index: i,
                  offset: current * prefs.pageSize,
                  open: openRow,
                  onToggle: () => toggleOpen(e.id),
                  editing,
                  addedSolution,
                  picked: picked.has(e.id),
                  onPick: () => togglePick(e.id),
                  detail: openRow ? details.get(e.id) : undefined,
                  // The same way in as the fault list: a double click on the wording, the cause or the solution opens
                  // the panel's one editor, seeded from this row. One click only selects text -- reading a row
                  // must not turn into editing it.
                  onEditField: openRow
                    ? () => {
                        const card = details.get(e.id)
                        if (card) props.onEdit?.(card)
                      }
                    : undefined,
                  // With no pager under it, the last row leans on the block's divider instead of drawing a
                  // second line 12px above it.
                  last: i === paged.length - 1 && pageCount <= 1,
                  editFieldTitle: '双击编辑这项内容',
                  // Only where there is something to throw away: the divider this button sits on is drawn for a
                  // waiting change, and a change is either solution or a wording now. Judging by the solution alone
                  // left a row carrying only a new wording with no way to drop it.
                  onDiscard:
                    addedSolution > 0 ||
                    String(card?.pendingWording ?? '').trim() !== '' ||
                    (Array.isArray(card?.pendingTags) && card.pendingTags.length > 0) ||
                    String(card?.pendingCause ?? '').trim() !== '' ||
                    String(card?.pendingEvidence ?? '').trim() !== '' ||
                    String(card?.pendingDelete ?? '').trim() !== ''
                      ? () => void discardOne(e.id)
                      : undefined,
                })
              }),
            ),
    // The pager, laid out exactly like the one under the fault list: the number on the row's centre line and
    // the two text buttons on the right.
    !folded && total > 0
      ? h(Pager, {
          page: current,
          pages: pageCount,
          label: total > 0 ? `第 ${current + 1} / ${pageCount} 页` : undefined,
          onChange: setPage,
        })
      : null,
  )
}
