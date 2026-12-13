/**
 * Response time: when a "טוב" was slow, and when the person had simply left.
 *
 * - The clock counts only time with the app in front (StudyPage pauses it in other apps/tabs).
 * - "Slow" is relative to the CARD: its normal time (a running average, kept in the card's
 *   lastAnswerMs) × 1.5, but never under a limit that grows with how much the answer asks to
 *   recall (a list of 6 gets far more time than one word). A card's first timed answer is
 *   never slow: there is nothing to compare it with yet.
 * - "Away" is relative to ALL cards too: far beyond the card's normal time and far beyond the
 *   average answer time over every card means the person left to do something else. Such an
 *   answer isn't judged and doesn't change any average.
 * - One unusual answer moves an average only a little (each answer is capped against it).
 */
import { findClozes } from './cloze'
import { STUDY } from './studyConfig'
import type { Card } from './types'

const LIST_LINE = /^([-*•]|\d+[.)])\s+/

/** How many things a piece of answer text asks to recall (≥ 1). */
export function itemsIn(text: string | undefined): number {
  if (!text?.trim()) return 1
  // Math counts as one thing (its commas are not a list).
  const s = text.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g, 'M')
  const lines = s
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\|?[\s:|-]+\|?$/.test(l)) // not table separator rows
  const listed = lines.filter((l) => LIST_LINE.test(l)).length
  let n = listed >= 2 ? listed : lines.length
  // One short line: its comma / semicolon parts ("1,000" is a number, not two parts).
  if (n === 1 && s.length <= 200) n = s.split(/[;،]|,(?!\d)/).filter((p) => p.trim()).length
  return Math.max(1, Math.min(STUDY.maxAnswerItems, n))
}

/** How many things the card asks to recall: its answer's items, or its own clozes' items. */
export function answerItems(card: Pick<Card, 'type' | 'back' | 'text' | 'clozeIndex'>): number {
  if (card.type === 'basic') return itemsIn(card.back)
  if (card.type === 'cloze') {
    const own = findClozes(card.text ?? '').filter((m) => m.index === card.clozeIndex)
    const n = own.reduce((sum, m) => sum + itemsIn(m.content), 0)
    return Math.max(1, Math.min(STUDY.maxAnswerItems, n))
  }
  return 1
}

export interface TimingInput {
  /** Active ms from showing the card to "הצג תשובה" (time in other apps excluded). */
  answerMs?: number
  /** Things to recall (answerItems). */
  items?: number
  /** Question length in characters (reading time). */
  textLength?: number
  /** The card's normal time so far (undefined = never timed). */
  typicalMs?: number
  /** Average answer time over all cards (undefined = not known yet). */
  globalMs?: number
}

export type TimingVerdict = 'untimed' | 'first' | 'ok' | 'slow' | 'away'

/** Limit below which an answer is never slow, from how much there is to read and recall. */
export function loadLimit(items = 1, textLength = 0): number {
  return STUDY.slowBaseMs + Math.max(0, items - 1) * STUDY.slowPerItemMs + Math.max(0, textLength - STUDY.slowFreeChars) * STUDY.slowMsPerChar
}

/** Beyond this the person had left the card (see the file comment). */
export function awayLimit({ items, textLength, typicalMs, globalMs }: TimingInput): number {
  const own = STUDY.awayVsTypical * Math.max(typicalMs ?? 0, loadLimit(items, textLength))
  const all = globalMs !== undefined ? STUDY.awayVsGlobal * globalMs : STUDY.awayNoGlobalMs
  return Math.max(STUDY.awayMinMs, own, all)
}

/** At or beyond this a "טוב" is slow (only once the card has a normal time). */
export function slowLimit({ items, textLength, typicalMs }: TimingInput): number {
  return Math.max(loadLimit(items, textLength), STUDY.slowVsTypical * (typicalMs ?? 0))
}

/** Running average that one outlier can move only a little. */
export function nextAverage(old: number | undefined, sample: number, weight: number, maxStep: number): number {
  if (old === undefined || old <= 0) return Math.round(sample)
  return Math.round(old + weight * (Math.min(sample, maxStep * old) - old))
}

/** The verdict on one answer, and the card's new normal time (undefined = keep the old one). */
export function judgeTime(t: TimingInput): { verdict: TimingVerdict; typicalMs?: number } {
  const { answerMs, typicalMs } = t
  if (answerMs === undefined) return { verdict: 'untimed' }
  const ms = Math.min(STUDY.maxAnswerMs, Math.max(0, answerMs))
  if (ms > awayLimit(t)) return { verdict: 'away' }
  const next = Math.min(STUDY.maxAnswerMs, nextAverage(typicalMs, ms, STUDY.typicalWeight, STUDY.typicalMaxStep))
  if (typicalMs === undefined) return { verdict: 'first', typicalMs: next }
  return { verdict: ms >= slowLimit(t) ? 'slow' : 'ok', typicalMs: next }
}

/** The all-cards average after one answer (away answers are left out by the caller). */
export function nextGlobal(old: number | undefined, answerMs: number): number {
  return nextAverage(old, Math.min(STUDY.maxAnswerMs, answerMs), STUDY.globalWeight, STUDY.globalMaxStep)
}

/** Starting all-cards average from the cards' normal times (median; needs a few to be fair). */
export function seedGlobal(typicals: (number | undefined)[]): number | undefined {
  const xs = typicals.filter((x): x is number => typeof x === 'number' && x > 0).sort((a, b) => a - b)
  return xs.length >= 5 ? xs[Math.floor(xs.length / 2)] : undefined
}
