/**
 * A "note" is one source that produces several study cards:
 * a cloze text (one card per cN) or an occlusion image (one card per mask).
 * Each card is its own Firestore document; siblings share `noteId`.
 * These helpers compute what to create / update / delete when a note is saved,
 * keeping learning progress on cards whose key still exists.
 */
import { clozeIndices } from './cloze'
import { groupKey, targetMasks, targetsOf, type Target } from './occlusion'
import type { Card, ImageDirection, ImageNote, Mask, OcclusionMode, RevealStyle } from './types'

export interface NotePlan {
  create: Partial<Card>[]
  update: { id: string; patch: Partial<Card> }[]
  remove: string[]
  /** Image notes: the note doc to write (the cards then carry no boxes of their own). */
  note?: ImageNote
}

function plan<K>(existing: Card[], keys: K[], keyOf: (c: Card) => K, build: (k: K) => Partial<Card>): NotePlan {
  const byKey = new Map(existing.map((c) => [keyOf(c), c]))
  const wanted = new Set(keys)
  return {
    create: keys.filter((k) => !byKey.has(k)).map(build),
    update: keys.filter((k) => byKey.has(k)).map((k) => ({ id: byKey.get(k)!.id, patch: build(k) })),
    remove: existing.filter((c) => !wanted.has(keyOf(c))).map((c) => c.id),
  }
}

export function planClozeNote(
  existing: Card[],
  noteId: string,
  data: { text: string; back: string; tags: string[]; imageId?: string },
): NotePlan {
  return plan(existing, clozeIndices(data.text), (c) => c.clozeIndex ?? 0, (clozeIndex) => ({
    type: 'cloze',
    noteId,
    clozeIndex,
    text: data.text,
    back: data.back,
    tags: data.tags,
    ...(data.imageId ? { imageId: data.imageId } : {}),
  }))
}

export interface ImageNoteData {
  imageId: string
  masks: Mask[]
  occlusionMode: OcclusionMode
  revealStyle: RevealStyle
  prompt: string
  extra?: string
  locate?: boolean
  typeAnswer?: boolean
  tags: string[]
}

/** Planning key of an image card: direction + target. */
const imageKey = (c: Pick<Card, 'direction' | 'maskId'>) => `${c.direction ?? 'name'}|${c.maskId ?? ''}`

/** The boxes an existing card asked about (by its old key), as ids. */
function oldMemberIds(c: Card): string[] {
  const own = targetMasks(c.masks, c.maskId).map((m) => m.id)
  return own.length ? own : c.maskId ? [c.maskId] : []
}

/** What a box looks like to its card (id, source and group don't change the question). */
const face = (ms: Mask[]) =>
  JSON.stringify(ms.map((m) => ({ x: m.x, y: m.y, w: m.w, h: m.h, label: m.label, hint: m.hint ?? '', note: m.note ?? '' })))

/**
 * Cards for an occluded image (see lib/occlusion): one "name it" card per target, plus a
 * "where is it?" card per labelled target when `locate` is on. Existing cards keep their
 * progress when their target survives; a target whose key changed (boxes grouped or
 * ungrouped) takes over an orphaned card that asked about one of its boxes. The plan also
 * carries the note doc to write; cards then store no boxes of their own (the store removes
 * the copies older cards had).
 */
export function planOcclusionNote(existing: Card[], noteId: string, data: ImageNoteData, createdAt = Date.now()): NotePlan {
  const targets = targetsOf(data.masks)
  const wanted: { direction: ImageDirection; target: Target }[] = [
    ...targets.map((target) => ({ direction: 'name' as const, target })),
    ...(data.locate ? targets.filter((t) => t.label).map((target) => ({ direction: 'locate' as const, target })) : []),
  ]
  const wantedKeys = new Set(wanted.map((w) => `${w.direction}|${w.target.key}`))
  const byKey = new Map(existing.map((c) => [imageKey(c), c]))
  const orphans = existing.filter((c) => !wantedKeys.has(imageKey(c)))
  const adopted = new Set<string>()

  const out: NotePlan = { create: [], update: [], remove: [] }
  for (const { direction, target } of wanted) {
    const key = `${direction}|${target.key}`
    const ids = target.masks.map((m) => m.id)
    let card = byKey.get(key)
    if (!card) {
      card = orphans.find((c) => !adopted.has(c.id) && (c.direction ?? 'name') === direction && oldMemberIds(c).some((id) => ids.includes(id)))
      if (card) adopted.add(card.id)
    }
    const patch: Partial<Card> = {
      type: 'image',
      noteId,
      maskId: target.key,
      imageId: data.imageId,
      tags: data.tags,
      ...(direction === 'locate' ? { direction } : {}),
    }
    if (!card) {
      out.create.push(patch)
      continue
    }
    const changed =
      card.maskId !== target.key || (card.imageId ?? '') !== data.imageId || face(targetMasks(card.masks, card.maskId)) !== face(target.masks)
    out.update.push({ id: card.id, patch: changed ? { ...patch, lapsesSinceEdit: 0 } : patch })
  }
  out.remove = orphans.filter((c) => !adopted.has(c.id)).map((c) => c.id)
  out.note = {
    id: noteId,
    type: 'image',
    imageId: data.imageId,
    masks: data.masks,
    occlusionMode: data.occlusionMode,
    revealStyle: data.revealStyle,
    prompt: data.prompt,
    tags: data.tags,
    createdAt,
    ...(data.extra?.trim() ? { extra: data.extra } : {}),
    ...(data.locate ? { locate: true } : {}),
    ...(data.typeAnswer ? { typeAnswer: true } : {}),
  }
  return out
}

/** What deleting some cards changes besides the cards themselves (see planCardDeletion). */
export interface DeletionPlan {
  /** Cards to delete (the chosen ones, plus the other direction of a target with `wholeTarget`). */
  cards: string[]
  /** Note docs whose box list shrinks. */
  notes: { id: string; masks: Mask[] }[]
  /** Note docs left without cards. */
  deleteNotes: string[]
  /** Older image cards (boxes copied on every card) whose copy shrinks. */
  cardMasks: { id: string; maskId: string; masks: Mask[] }[]
  /** Images no remaining card uses. */
  images: string[]
}

/**
 * Deleting cards keeps each image's box list in step with its cards: a box (or group) that no
 * card asks about any more is removed from the image, so saving the image in the editor later
 * doesn't bring its card back. `wholeTarget` also deletes the other direction's card of the
 * same target ("name it" / "where is it?"), i.e. the box itself goes. Cloze cards are deleted
 * alone: their text still has the cN, so the editor recreates them on the next save.
 * `cards` are the deck's cards as the store gives them (note fields merged in).
 */
export function planCardDeletion(doomed: Card[], cards: Card[], notes: ReadonlySet<string>, wholeTarget = false): DeletionPlan {
  const ids = new Set(doomed.map((c) => c.id))
  if (wholeTarget) {
    for (const d of doomed) {
      if (d.type !== 'image' || !d.noteId) continue
      for (const c of cards) if (c.noteId === d.noteId && c.type === 'image' && c.maskId === d.maskId) ids.add(c.id)
    }
  }
  const gone = cards.filter((c) => ids.has(c.id))
  const rest = cards.filter((c) => !ids.has(c.id))
  const plan: DeletionPlan = { cards: [...ids], notes: [], deleteNotes: [], cardMasks: [], images: [] }

  for (const noteId of new Set(gone.filter((c) => c.type === 'image' && c.noteId).map((c) => c.noteId!))) {
    const siblings = rest.filter((c) => c.noteId === noteId && c.type === 'image')
    if (!siblings.length) {
      if (notes.has(noteId)) plan.deleteNotes.push(noteId)
      continue
    }
    const masks = siblings[0].masks ?? []
    const live = new Set(siblings.map((c) => c.maskId))
    // Cover boxes belong to no card: they stay while the image has cards.
    const kept = masks.filter((m) => m.cover || live.has(groupKey(m)) || live.has(m.id))
    if (kept.every((m) => m.cover) || kept.length === masks.length) continue
    if (notes.has(noteId)) plan.notes.push({ id: noteId, masks: kept })
    else plan.cardMasks.push(...siblings.map((c) => ({ id: c.id, maskId: c.maskId!, masks: kept })))
  }

  const used = new Set(rest.map((c) => c.imageId))
  plan.images = [...new Set(gone.map((c) => c.imageId).filter((x): x is string => !!x && !used.has(x)))]
  return plan
}

/** Content fields whose change resets a card's leech count ("שוב" since the last edit). */
const CONTENT_KEYS = ['front', 'back', 'text', 'masks', 'imageId', 'variants'] as const

/** True when `patch` changes the card's content (not just tags or settings). */
export function changesContent(card: Card, patch: Partial<Card>): boolean {
  const norm = (v: unknown) => JSON.stringify(v === '' || v === undefined ? null : v)
  const same = (a: unknown, b: unknown) => norm(a) === norm(b)
  return CONTENT_KEYS.some((k) => {
    if (!(k in patch)) return false
    // An image card only cares about its own boxes (other masks of the image may move freely).
    if (k === 'masks' && card.type === 'image') {
      const own = (masks?: Mask[]) => targetMasks(masks, card.maskId)
      return !same(own(patch.masks), own(card.masks))
    }
    return !same(patch[k], card[k])
  })
}

/** Adds lapsesSinceEdit: 0 to the updates whose content changed. */
export function resetLeechOnEdit(plan: NotePlan, existing: Card[]): NotePlan {
  const byId = new Map(existing.map((c) => [c.id, c]))
  return {
    ...plan,
    update: plan.update.map((u) => {
      const card = byId.get(u.id)
      return card && changesContent(card, u.patch) ? { ...u, patch: { ...u.patch, lapsesSinceEdit: 0 } } : u
    }),
  }
}

/**
 * Image notes whose move to a note doc stopped halfway: the note doc was written but some of
 * its cards still carry their own copy of the boxes (an editor save crashed after writing the
 * note, so new boxes got no card and old cards kept their copies). `rawCards` are the cards as
 * stored, without note fields merged in.
 */
export function halfMovedNotes(rawCards: Card[], notes: ImageNote[]): ImageNote[] {
  const stale = new Set(rawCards.filter((c) => c.type === 'image' && c.noteId && Array.isArray(c.masks)).map((c) => c.noteId!))
  return notes.filter((n) => stale.has(n.id))
}

/** The plan that finishes such a note: the missing cards are created and the old copies dropped. */
export function planNoteRepair(note: ImageNote, cards: Card[]): NotePlan {
  const siblings = cards.filter((c) => c.type === 'image' && c.noteId === note.id)
  return planOcclusionNote(
    siblings,
    note.id,
    {
      imageId: note.imageId,
      masks: note.masks,
      occlusionMode: note.occlusionMode,
      revealStyle: note.revealStyle,
      prompt: note.prompt,
      extra: note.extra,
      locate: note.locate,
      typeAnswer: note.typeAnswer,
      tags: note.tags ?? [],
    },
    note.createdAt,
  )
}
