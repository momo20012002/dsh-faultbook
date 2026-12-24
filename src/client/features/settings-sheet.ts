import { Popover, Segmented, Dropdown } from '../controls.js'
import { NumberField, tipRow } from './settings.js'
import { h } from '../h.ts'
import type { MountStatus } from '../mount.js'
import type { Prefs } from '../prefs.js'
import type { PanelCall } from '../client-api.js'
import type { WarmupResponse } from '../../contracts/api.ts'
import { PAGE_SIZES } from '../prefs.js'

export interface SettingsSheetProps {
  show: boolean
  onClose: () => void
  gearRef: { current?: unknown }
  mount: MountStatus
  mountDetail: (mount: MountStatus) => string
  prefs: Prefs
  call: PanelCall
  warmup: WarmupResponse
  /** The length at which a hit or a proposal calls an entry long; 0 is off. */
  longEntry: { chars: number }
  workspace: string
  actions: {
    mount: { ask: (mode: string) => void }
    page: { setSize: (patch: Partial<Prefs>) => void; setPage: (page: number) => void }
    warmup: { set: (value: number) => void }
    longEntry: { set: (value: number) => void }
  }
}

export function SettingsSheet(props: SettingsSheetProps) {
  const { show, onClose, gearRef, mount, mountDetail, prefs, warmup, longEntry, actions } = props
  if (!show) return null
  return h(
    Popover,
    {
      key: 'settings',
      label: '故障手册设置',
      ignore: gearRef,
      returnFocus: gearRef,
      onClose,
      // Wider than the panel's own column: each row keeps its label, its short clause and its control on one
      // line, and that line does not fit in 322px. It hangs off the panel's left edge, so the viewport is the
      // only bound it needs.
      width: 'min(420px, calc(100vw - 24px))',
    },
    h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 6 } }, '设置'),
    // 挂载方式 first, then the numbers, then the switches. Every control sits in the same 74px slot, drawn
    // from its right edge, so the column of controls lines up instead of each row stopping wherever its own
    // widget happens to end. No rules between rows: the slots already hold the columns.
    //
    // Each row carries one short visible clause beside its label saying what the thing does, and nothing else:
    // no state word, no running count. The control already shows its own state, and the rest lives in the
    // row's tooltip.
    tipRow(
      '挂载方式',
      h(
        'span',
        { style: { display: 'flex', justifyContent: 'flex-end' } },
        h(Segmented, {
          value: mount.effective,
          options: [
            {
              value: 'native',
              label: '内置右侧栏',
              title: '面板显示在 DSH 自带的右侧栏',
              disabled: !mount.nativeReady,
            },
            {
              value: 'better',
              label: 'better-sidebar',
              title: '面板显示在 better-sidebar 提供的页签里',
              disabled: !mount.betterReady,
            },
          ],
          onChange: (next: string) => {
            actions.mount.ask(next)
          },
        }),
      ),
      [mountDetail(mount), mount.reason].filter((line) => line).join(' '),
      '选择面板所在的侧边栏',
    ),
    tipRow(
      '每页显示条数',
      h(
        'span',
        { style: { display: 'flex', alignItems: 'center', width: 60, justifyContent: 'flex-end' } },
        h(Dropdown, {
          value: String(prefs.pageSize),
          width: 60,
          title: '可选 10 / 20 / 50',
          options: PAGE_SIZES.map((n) => ({ value: String(n), label: String(n) })),
          onChange: (v: string) => {
            actions.page.setSize({ pageSize: Number(v) })
            actions.page.setPage(0)
          },
        }),
      ),
      '可选 10 / 20 / 50',
      '修改后返回第 1 页',
    ),
    tipRow(
      '条目数下限',
      h(NumberField, {
        value: warmup.minEntries,
        min: 0,
        maxLength: 4,
        title: '已确认结论少于该数值时，无结果查询仅提示正在积累；设为 0 关闭',
        onChange: (next: number) => actions.warmup.set(next),
      }),
      // The progress used to sit beside the label as 86/30. It belongs here: a row says what the setting does,
      // and this is the number behind the tooltip.
      warmup.minEntries === 0
        ? '已关闭，无结果查询照常记录'
        : '已确认 ' +
            warmup.have +
            ' 条，需要 ' +
            warmup.need +
            ' 条' +
            // Labels, not a classification: a row carries several and each is counted, so these numbers add
            // up to more than the row count. Saying so keeps the reader from taking the sum for a total.
            (warmup.labels.length > 0
              ? '（' +
                warmup.labels
                  .slice(0, 4)
                  .map((row) => row.label + ':' + row.count)
                  .join(' / ') +
                '，一条可带多个标签）'
              : '，暂无已确认结论') +
            '；设为 0 关闭',
      '低于此值时，无结果查询仅提示正在积累',
    ),
    tipRow(
      '自动保存条数',
      h(NumberField, {
        value: prefs.autoSaveAt,
        maxLength: 3,
        title: '待审核建议达到该条数时自动保存',
        onChange: (next: number) => actions.page.setSize({ autoSaveAt: next }),
      }),
      prefs.autoSaveOn ? '已开启，也可在待审核建议右侧关闭' : '已关闭，可在待审核建议右侧开启',
      '待审核建议达到该条数时自动保存',
    ),
    tipRow(
      '超长提醒',
      h(NumberField, {
        value: longEntry.chars,
        // Counted in characters, not entries: the field's default unit is 条, which would read as a number of
        // rows. One Chinese character is one, so 字 is the same measure the tool uses.
        unit: '字',
        min: 0,
        maxLength: 5,
        title: '超过该字数时，查询结果会提示模型精简内容；设为 0 关闭',
        onChange: (next: number) => actions.longEntry.set(next),
      }),
      // The count in the row is what the reminder costs when it fires: a sentence on the answer, once.
      longEntry.chars === 0 ? '已关闭，超长条目不再提示' : longEntry.chars + ' 字以上会提示模型精简内容，设为 0 关闭',
      '超过该字数时提醒压缩内容',
    ),
  )
}
