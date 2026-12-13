import { useSyncExternalStore } from 'react'

/** Per-device preferences in localStorage (not synced; harmless if storage is unavailable). */

function readBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : v === '1'
  } catch {
    return fallback
  }
}

function boolPref(key: string, fallback: boolean) {
  let value = readBool(key, fallback)
  const listeners = new Set<() => void>()
  const set = (on: boolean) => {
    value = on
    try {
      localStorage.setItem(key, on ? '1' : '0')
    } catch {
      /* ignore */
    }
    listeners.forEach((l) => l())
  }
  const use = () =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      () => value,
    )
  return { set, use, get: () => value }
}

const swipe = boolPref('kartisiyot.swipe', false)
/** Swipe gestures in the study screen (off by default). */
export const setSwipePref = swipe.set
export const useSwipePref = swipe.use

const slowGood = boolPref('kartisiyot.slowGoodAsHard', true)
/** Response time: a slow "טוב" counts as "קשה" for mastery (on by default; see lib/answerTime). */
export const setSlowGoodPref = slowGood.set
export const useSlowGoodPref = slowGood.use

const quitSummary = boolPref('kartisiyot.quitSummary', true)
/** Leaving a session early shows the session summary (on by default). */
export const setQuitSummaryPref = quitSummary.set
export const useQuitSummaryPref = quitSummary.use

/* ── Category (tag chip) picked on each deck's page ──
 * Kept for the app session (sessionStorage): it survives studying, editing, deleting and coming
 * back to the deck, and changes only when another chip is picked. Closing the app clears it. */
const CATEGORY_KEY = 'kartisiyot.deckCategory'
const categoryListeners = new Set<() => void>()
let categories: Record<string, string> = (() => {
  try {
    const v = JSON.parse(sessionStorage.getItem(CATEGORY_KEY) ?? '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, string>) : {}
  } catch {
    return {}
  }
})()

export function setDeckCategory(deckId: string, tag: string | null) {
  const { [deckId]: _old, ...rest } = categories
  categories = tag === null ? rest : { ...rest, [deckId]: tag }
  try {
    sessionStorage.setItem(CATEGORY_KEY, JSON.stringify(categories))
  } catch {
    /* ignore: it's kept in memory for this tab */
  }
  categoryListeners.forEach((l) => l())
}

/** The category picked on this deck's page (null = all cards), and its setter. */
export function useDeckCategory(deckId: string | undefined): [string | null, (tag: string | null) => void] {
  const tag = useSyncExternalStore(
    (l) => {
      categoryListeners.add(l)
      return () => categoryListeners.delete(l)
    },
    () => (deckId ? (categories[deckId] ?? null) : null),
  )
  return [typeof tag === 'string' ? tag : null, (t) => deckId && setDeckCategory(deckId, t)]
}

/* ── Average answer time over all cards (this device) ──
 * The yardstick for "left to do something else" (lib/answerTime awayLimit). */
const GLOBAL_TIME_KEY = 'kartisiyot.globalAnswerMs'
let globalAnswerMs: number | undefined = (() => {
  try {
    const v = Number(localStorage.getItem(GLOBAL_TIME_KEY))
    return Number.isFinite(v) && v > 0 ? v : undefined
  } catch {
    return undefined
  }
})()

export function getGlobalAnswerMs(): number | undefined {
  return globalAnswerMs
}

export function setGlobalAnswerMs(ms: number) {
  globalAnswerMs = ms
  try {
    localStorage.setItem(GLOBAL_TIME_KEY, String(Math.round(ms)))
  } catch {
    /* ignore: kept in memory */
  }
}
