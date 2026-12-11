/**
 * Checking a typed answer against an image label — pure functions.
 *
 * Both sides are normalised first: Unicode NFC, niqqud / cantillation and Latin accents removed,
 * Hebrew final letters folded (ם→מ…), case ignored, punctuation and extra spaces dropped.
 * A label may hold alternatives separated by "/" ("Atrium / Auricle"), and a part in
 * parentheses is optional ("Aorta (ascending)" also accepts "aorta").
 * Spaces between words don't matter. A small spelling slip (edit distance relative to length)
 * counts as "close".
 */
import type { Rating } from './types'

export type AnswerVerdict = 'correct' | 'close' | 'wrong' | 'empty'

const FINALS: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' }

export function normalizeAnswer(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // niqqud, cantillation, accents
    .normalize('NFC')
    .toLowerCase()
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Every accepted form of a label (normalised, without duplicates). */
export function answerAlternatives(label: string): string[] {
  const out = new Set<string>()
  for (const part of label.split('/')) {
    const full = normalizeAnswer(part)
    if (full) out.add(full)
    const short = normalizeAnswer(part.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '))
    if (short) out.add(short)
  }
  return [...out]
}

/** Levenshtein distance (two rows). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/** Slips allowed for an answer of this length: none up to 3 letters, then 1, 2, 3. */
export function allowedSlips(length: number): number {
  if (length <= 3) return 0
  if (length <= 6) return 1
  if (length <= 12) return 2
  return 3
}

/** Compares what was typed with the label (or several labels, e.g. a group of boxes). */
export function checkAnswer(typed: string, labels: string | string[]): AnswerVerdict {
  const t = normalizeAnswer(typed)
  if (!t) return 'empty'
  const alts = (Array.isArray(labels) ? labels : [labels]).flatMap(answerAlternatives)
  if (!alts.length) return 'wrong'
  // Spaces don't matter ("basement membrane" / "basementmembrane").
  const squash = (s: string) => s.replace(/ /g, '')
  if (alts.some((a) => a === t || squash(a) === squash(t))) return 'correct'
  const close = alts.some((a) => {
    const d = Math.min(editDistance(t, a), editDistance(squash(t), squash(a)))
    return d <= allowedSlips(a.length)
  })
  return close ? 'close' : 'wrong'
}

/** The rating to suggest after a typed answer. */
export function suggestedForAnswer(v: AnswerVerdict): Rating {
  return v === 'correct' ? 'good' : v === 'close' ? 'hard' : 'again'
}
