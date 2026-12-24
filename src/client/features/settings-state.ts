import { callSettingsLongEntry, callSettingsMiss, callSettingsWarmup, type PanelCall } from '../client-api.js'
import type { WarmupResponse } from '../../contracts/api.ts'

const { useEffect, useState } = require('react')

const EMPTY_WARMUP: WarmupResponse = { minEntries: 30, have: 0, need: 30, labels: [] }

export interface SettingsState {
  missOn: boolean
  setMissOn: (value: boolean) => void
  /** The last attempt to keep a question threw: the switch says keep, but nothing is being kept. */
  missBroken: boolean
  warmup: WarmupResponse
  setWarmup: (value: number) => void
  /** The length at which a hit or a proposal calls an entry long; 0 is off. */
  longEntry: { chars: number }
  setLongEntry: (value: number) => void
}

/** Load the session switches and meters when the settings sheet opens; old hosts keep their defaults. */
export function useSettings(call: PanelCall, active: boolean): SettingsState {
  const [missOn, setMissOn] = useState(true)
  const [missBroken, setMissBroken] = useState(false)
  const [warmup, setWarmupState] = useState(EMPTY_WARMUP)
  const [longEntry, setLongEntryState] = useState({ chars: 800 })

  useEffect(() => {
    if (!active) return
    let dropped = false
    callSettingsMiss(call)
      .then((value) => {
        if (dropped || !value) return
        setMissOn(value.missLog !== false)
        setMissBroken(value.missBroken === true)
      })
      .catch(() => {
        /* an older host has no switch; misses stay recorded */
      })
    callSettingsWarmup(call)
      .then((value) => {
        if (!dropped && value) setWarmupState(value)
      })
      .catch(() => {
        /* an older host has no meter; keep the documented default */
      })
    callSettingsLongEntry(call)
      .then((value) => {
        if (!dropped && value) setLongEntryState(value)
      })
      .catch(() => {
        /* an older host has no threshold; the answer says nothing about length */
      })
    return () => {
      dropped = true
    }
  }, [active, call])

  const setWarmup = (value: number) => {
    const previous = warmup
    setWarmupState({ ...warmup, minEntries: value, need: value })
    callSettingsWarmup(call, value)
      .then((next) => setWarmupState(next))
      .catch(() => setWarmupState(previous))
  }

  const setLongEntry = (value: number) => {
    const previous = longEntry
    setLongEntryState({ chars: value })
    callSettingsLongEntry(call, value)
      .then((next) => setLongEntryState(next))
      .catch(() => setLongEntryState(previous))
  }

  const setMiss = (value: boolean) => {
    const previous = missOn
    setMissOn(value)
    callSettingsMiss(call, value)
      .then(() => setMissBroken(false))
      .catch(() => {
        setMissOn(previous)
        setMissBroken(previous)
      })
  }

  return { missOn, setMissOn: setMiss, missBroken, warmup, setWarmup, longEntry, setLongEntry }
}
