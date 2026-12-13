/**
 * Changing an existing card's type in the editor (e.g. mid-session): what carries over to the
 * new type's fields, and which stored fields of the old type must be removed on save.
 */
import { findClozes, replaceClozes, unwrapCloze } from './cloze'
import type { Card, CardType, ProblemVariant } from './types'

export interface EditorFields {
  front: string
  back: string
  text: string
  variants: ProblemVariant[]
}

const blank = (s: string) => !s.trim()
const emptyVariants = (vs: ProblemVariant[]) => vs.every((v) => blank(v.front) && v.steps.every((s) => blank(s.title) && blank(s.body)))

/**
 * Fills the new type's fields from the old ones, so switching type doesn't start from an empty
 * form. Fields the person already filled are never overwritten. `clozeIndex` is the cloze the
 * card asked about (its own answer becomes the basic card's answer).
 */
export function carryFields(from: CardType, to: CardType, f: EditorFields, clozeIndex?: number): EditorFields {
  if (from === to) return f
  const out = { ...f }
  // The question as plain text, whatever the old type.
  const question =
    from === 'cloze'
      ? replaceClozes(f.text, (m) => (m.index === clozeIndex ? '[…]' : m.content)).trim()
      : from === 'problem'
        ? (f.variants.find((v) => !blank(v.front))?.front ?? f.front).trim()
        : f.front.trim()
  // The answer as plain text.
  const answer =
    from === 'cloze'
      ? [findClozes(f.text).filter((m) => m.index === clozeIndex).map((m) => m.content).join(', '), f.back.trim()].filter(Boolean).join('\n\n')
      : from === 'problem'
        ? (f.variants.find((v) => !blank(v.front)) ?? f.variants[0])?.steps
            .map((s) => [s.title.trim(), s.body.trim()].filter(Boolean).join('\n'))
            .filter(Boolean)
            .join('\n\n') ?? ''
        : f.back.trim()

  if (to === 'basic') {
    if (blank(out.front)) out.front = question
    if (blank(out.back) || from === 'cloze') out.back = answer
  } else if (to === 'cloze') {
    // The cloze still has to be marked; the old answer stays as the extra on the answer side.
    if (blank(out.text)) out.text = question
    if (from === 'problem' && blank(out.back)) out.back = answer
  } else if (to === 'problem') {
    if (emptyVariants(out.variants)) out.variants = [{ front: question, steps: [{ title: '', body: answer }] }]
  }
  return out
}

/** Stored fields each type uses (besides the shared ones: tags, progress, imageId). */
const FIELDS: Record<Exclude<CardType, 'image'>, (keyof Card)[]> = {
  basic: ['front', 'back'],
  cloze: ['text', 'back', 'clozeIndex', 'noteId'],
  problem: ['front', 'group', 'variants', 'lastVariant'],
}
const CONVERTIBLE: (keyof Card)[] = ['front', 'back', 'text', 'clozeIndex', 'noteId', 'group', 'variants', 'lastVariant']

/** Fields of the old type the card still stores and the new type doesn't use: removed on save. */
export function staleKeys(card: Card, to: CardType): (keyof Card)[] {
  if (card.type === to || to === 'image') return []
  return CONVERTIBLE.filter((k) => !FIELDS[to].includes(k) && card[k] !== undefined)
}

/**
 * A cloze card leaving its text (converted to another type): its cloze becomes plain text in
 * the cards still asking about the same text, so saving that text later doesn't bring it back.
 */
export function detachCloze(card: Card, cards: Card[]): { id: string; text: string }[] {
  if (card.type !== 'cloze' || !card.noteId || card.clozeIndex === undefined) return []
  return cards
    .filter((c) => c.id !== card.id && c.noteId === card.noteId && c.type === 'cloze' && c.text)
    .map((c) => ({ id: c.id, text: unwrapCloze(c.text!, card.clozeIndex!) }))
}
