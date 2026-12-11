/**
 * Image occlusion helpers: pure functions shared by the editor, the study screen and the store.
 *
 * TARGETS
 *   A card asks about one target: a single box, or every box of one group (e.g. the same
 *   structure labelled on the left and on the right). A target's key is the box id, or
 *   "g:<group>" for a group, and is stored on the card as `maskId`. Older cards (one card
 *   per box, no groups) therefore keep their key.
 *
 * NOTE DOCS
 *   The image, its boxes and its settings live in one note doc per image; withNote() merges it
 *   into each card for display. Cards saved before note docs existed carry the same fields
 *   themselves, so a card without a note doc renders as before.
 */
import { checkAnswer, suggestedForAnswer } from './answerMatch'
import type { Card, ImageNote, Mask, Rating } from './types'

export const DEFAULT_PROMPT = 'מה המבנה המסומן?'

export const groupKey = (m: Pick<Mask, 'id' | 'group'>) => (m.group ? `g:${m.group}` : m.id)

export interface Target {
  key: string
  masks: Mask[]
  /** The answer: the boxes' distinct labels, joined with " / ". */
  label: string
}

/** Distinct non-empty labels of some boxes, joined with " / " (a group repeats one label). */
export function targetLabel(masks: Mask[]): string {
  const seen: string[] = []
  for (const m of masks) {
    const l = m.label.trim()
    if (l && !seen.includes(l)) seen.push(l)
  }
  return seen.join(' / ')
}

/** The targets of an image, in the order their first box appears ("cover" boxes are never asked). */
export function targetsOf(masks: Mask[]): Target[] {
  const byKey = new Map<string, Mask[]>()
  for (const m of masks) {
    if (m.cover) continue
    const k = groupKey(m)
    const list = byKey.get(k)
    if (list) list.push(m)
    else byKey.set(k, [m])
  }
  return [...byKey].map(([key, ms]) => ({ key, masks: ms, label: targetLabel(ms) }))
}

/** The boxes a card with this key hides (a box id that later joined a group still finds its box). */
export function targetMasks(masks: Mask[] | undefined, key: string | undefined): Mask[] {
  if (!masks || !key) return []
  const hit = masks.filter((m) => !m.cover && groupKey(m) === key)
  return hit.length ? hit : masks.filter((m) => !m.cover && m.id === key)
}

/** 1-based number of a target among the image's targets (0 = not found). */
export function targetNumber(masks: Mask[] | undefined, key: string | undefined): number {
  if (!masks || !key) return 0
  const i = targetsOf(masks).findIndex((t) => t.key === key)
  if (i >= 0) return i + 1
  const own = masks.find((m) => m.id === key)
  return own ? targetsOf(masks).findIndex((t) => t.masks.includes(own)) + 1 : 0
}

/** Note fields shown on an image card (the card's own values win only when there is no note doc). */
export function withNote(card: Card, note: ImageNote | undefined): Card {
  if (card.type !== 'image' || !note) return card
  return {
    ...card,
    imageId: note.imageId,
    masks: note.masks,
    occlusionMode: note.occlusionMode,
    revealStyle: note.revealStyle,
    prompt: note.prompt,
    extra: note.extra,
    locate: note.locate,
    typeAnswer: note.typeAnswer,
  }
}

/** The note an image card shows, built from the card itself when it has no note doc (older cards). */
export function noteOfCard(card: Card): Omit<ImageNote, 'id' | 'createdAt'> {
  return {
    type: 'image',
    imageId: card.imageId ?? '',
    masks: card.masks ?? [],
    occlusionMode: card.occlusionMode ?? 'hideOne',
    revealStyle: card.revealStyle ?? 'label',
    prompt: card.prompt ?? DEFAULT_PROMPT,
    extra: card.extra,
    locate: card.locate,
    typeAnswer: card.typeAnswer,
    tags: card.tags,
  }
}

/** Relative distance of a tap inside which it still counts as a hit (fingers are wide). */
export const TAP_SLOP = 0.02

/** True when the point (0–1) lies in one of the boxes, grown by `slop` on every side. */
export function hitTarget(masks: Pick<Mask, 'x' | 'y' | 'w' | 'h'>[], p: { x: number; y: number }, slop = TAP_SLOP): boolean {
  return masks.some((m) => p.x >= m.x - slop && p.x <= m.x + m.w + slop && p.y >= m.y - slop && p.y <= m.y + m.h + slop)
}

/**
 * Whether a label can be written inside its box at the answer size (≈14px, ≤ 2 lines), given
 * the box size in CSS pixels. Rough: an average glyph is about 0.55em wide.
 */
export function labelFits(label: string, boxW: number, boxH: number, fontPx = 14): boolean {
  const text = label.trim()
  if (!text) return true
  const lineH = fontPx * 1.15
  const lines = Math.floor((boxH - 2) / lineH)
  if (lines < 1) return false
  const perLine = Math.floor((boxW - 8) / (fontPx * 0.55))
  if (perLine < 1) return false
  // Words don't break, so the longest word must fit on a line.
  if (Math.max(...text.split(/\s+/).map((w) => w.length)) > perLine) return false
  return Math.ceil(text.length / perLine) <= Math.min(lines, 2)
}

/** What was done on the question side of an image card before revealing. */
export interface ImageAttempt {
  /** Typed answer (typed-answer mode). */
  typed?: string
  /** Tap on the image, 0–1 ("where is …?" cards). */
  tap?: { x: number; y: number }
}

/** True when the card asks to type the answer (a "name it" card of a labelled target, setting on). */
export function wantsTyping(card: Card): boolean {
  return !!card.typeAnswer && (card.direction ?? 'name') === 'name' && !!targetLabel(targetMasks(card.masks, card.maskId))
}

/**
 * The rating to suggest from what was typed or tapped (the user still chooses):
 * a tap in the target → "טוב", elsewhere → "שוב"; a typed answer by checkAnswer.
 */
export function suggestImageRating(card: Card, attempt: ImageAttempt | undefined): Rating | undefined {
  if (card.type !== 'image' || !attempt) return undefined
  const masks = targetMasks(card.masks, card.maskId)
  if (card.direction === 'locate') return attempt.tap ? (hitTarget(masks, attempt.tap) ? 'good' : 'again') : undefined
  if (attempt.typed === undefined || !wantsTyping(card)) return undefined
  return suggestedForAnswer(checkAnswer(attempt.typed, masks.map((m) => m.label)))
}
