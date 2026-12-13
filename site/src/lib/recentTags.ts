/**
 * Tag suggestions in the editors: the tags used most recently first. "Used" = saved on a card
 * in the editor on this device (kept per deck in localStorage); after those, the deck's other
 * tags by their newest card (works on a new device too).
 */
import type { Card } from './types'

const KEY = 'kartisiyot.recentTags'
const MAX_RECENT = 30

type Recent = Record<string, string[]>

function load(): Recent {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Recent) : {}
  } catch {
    return {}
  }
}

/** Tags this device saved on the deck's cards, most recent first. */
export function recentTags(deckId: string): string[] {
  const list = load()[deckId]
  return Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string') : []
}

/** Remembers the tags just saved on a card (they move to the front, in the order given). */
export function recordTags(deckId: string, tags: string[]) {
  if (!tags.length) return
  const all = load()
  all[deckId] = mergeRecent(all[deckId] ?? [], tags)
  try {
    localStorage.setItem(KEY, JSON.stringify(all))
  } catch {
    /* ignore: suggestions fall back to the deck's tags */
  }
}

/** The recent list after saving `used` (last tag of the card first). Pure. */
export function mergeRecent(recent: string[], used: string[]): string[] {
  const fresh = [...used].reverse()
  return [...new Set([...fresh, ...recent])].slice(0, MAX_RECENT)
}

/** Suggestions in order: recently used first, then the deck's tags by their newest card. Pure. */
export function orderTags(cards: Pick<Card, 'tags' | 'createdAt'>[], recent: string[]): string[] {
  const newest = new Map<string, number>()
  for (const c of cards) for (const t of c.tags) newest.set(t, Math.max(newest.get(t) ?? 0, c.createdAt))
  const rest = [...newest.keys()].sort((a, b) => newest.get(b)! - newest.get(a)! || a.localeCompare(b, 'he'))
  return [...new Set([...recent, ...rest])]
}
