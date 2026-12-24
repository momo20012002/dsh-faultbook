import { h } from '../h.ts'
import type { Prefs } from '../prefs.js'
import { SettingsSheet, type SettingsSheetProps } from './settings-sheet.js'

/** Everything the settings launcher needs; the sheet's actions object is assembled here, not in the panel. */
export interface SettingsLauncherProps extends Omit<SettingsSheetProps, 'actions'> {
  onMount: (mode: string) => void
  onPageSize: (patch: Partial<Prefs>) => void
  onPage: (page: number) => void
  onWarmup: (value: number) => void
  onLongEntry: (value: number) => void
}

/** The settings gear's sheet, with its callbacks grouped into the sheet's actions contract. */
export function SettingsLauncher(props: SettingsLauncherProps) {
  const {
    show,
    onClose,
    gearRef,
    mount,
    mountDetail,
    prefs,
    call,
    warmup,
    longEntry,
    workspace,
    onMount,
    onPageSize,
    onPage,
    onWarmup,
    onLongEntry,
  } = props
  const actions: SettingsSheetProps['actions'] = {
    mount: { ask: onMount },
    page: { setSize: onPageSize, setPage: onPage },
    warmup: { set: onWarmup },
    longEntry: { set: onLongEntry },
  }
  return h(SettingsSheet, {
    show,
    onClose,
    gearRef,
    mount,
    mountDetail,
    prefs,
    call,
    warmup,
    longEntry,
    workspace,
    actions,
  })
}
