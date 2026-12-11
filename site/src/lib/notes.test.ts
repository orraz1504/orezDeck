import { describe, expect, it } from 'vitest'
import { returnPath } from './nav'
import { changesContent, halfMovedNotes, planCardDeletion, planNoteRepair, planClozeNote, planOcclusionNote, resetLeechOnEdit, type ImageNoteData } from './notes'
import type { Card, ImageNote, Mask } from './types'

const card = (p: Partial<Card>): Card => ({
  id: 'x',
  type: 'basic',
  tags: [],
  createdAt: 1,
  mastery: 1,
  lastSeen: 1,
  lapses: 4,
  lapsesSinceEdit: 4,
  seenInRound: 1,
  lastRating: 'again',
  ...p,
})

describe('leech reset on edit', () => {
  it('only content changes count (front/back/text), not tags', () => {
    const c = card({ front: 'q', back: 'a' })
    expect(changesContent(c, { front: 'q', back: 'a', tags: ['new'] })).toBe(false)
    expect(changesContent(c, { front: 'q2' })).toBe(true)
    expect(changesContent(c, { back: 'a2' })).toBe(true)
  })

  it('cloze: resets the cards whose text changed', () => {
    const c1 = card({ id: 'k1', type: 'cloze', noteId: 'n', clozeIndex: 1, text: '{{c1::a}} {{c2::b}}' })
    const c2 = card({ id: 'k2', type: 'cloze', noteId: 'n', clozeIndex: 2, text: '{{c1::a}} {{c2::b}}' })
    const same = resetLeechOnEdit(planClozeNote([c1, c2], 'n', { text: '{{c1::a}} {{c2::b}}', back: '', tags: ['t'] }), [c1, c2])
    expect(same.update.every((u) => !('lapsesSinceEdit' in u.patch))).toBe(true)
    const edited = resetLeechOnEdit(planClozeNote([c1, c2], 'n', { text: '{{c1::a}} {{c2::B}}', back: '', tags: [] }), [c1, c2])
    expect(edited.update.every((u) => u.patch.lapsesSinceEdit === 0)).toBe(true)
  })

  it('image cards only reset when their own mask changes', () => {
    const masks = [
      { id: 'm1', x: 0, y: 0, w: 1, h: 1, label: 'A' },
      { id: 'm2', x: 0, y: 0, w: 1, h: 1, label: 'B' },
    ]
    const c = card({ type: 'image', maskId: 'm1', masks })
    expect(changesContent(c, { masks: [masks[0], { ...masks[1], label: 'C' }] })).toBe(false)
    expect(changesContent(c, { masks: [{ ...masks[0], label: 'Z' }, masks[1]] })).toBe(true)
  })
})

describe('returnPath', () => {
  it('only accepts in-app study paths', () => {
    expect(returnPath(new URLSearchParams({ return: '/deck/abc/study?mode=weak&resume=1' }))).toBe('/deck/abc/study?mode=weak&resume=1')
    expect(returnPath(new URLSearchParams({ return: 'https://evil.example' }))).toBeNull()
    expect(returnPath(new URLSearchParams({ return: '//evil.example/deck/a/study' }))).toBeNull()
    expect(returnPath(new URLSearchParams({ return: '/settings' }))).toBeNull()
    expect(returnPath(new URLSearchParams())).toBeNull()
  })
})

/* ───────────────────────── Image notes ───────────────────────── */

const box = (id: string, p: Partial<Mask> = {}): Mask => ({ id, x: 0.1, y: 0.1, w: 0.1, h: 0.05, label: id.toUpperCase(), source: 'manual', ...p })
const data = (masks: Mask[], p: Partial<ImageNoteData> = {}): ImageNoteData => ({
  imageId: 'img',
  masks,
  occlusionMode: 'hideAll',
  revealStyle: 'label',
  prompt: 'P',
  tags: ['t'],
  ...p,
})
const imageCard = (id: string, maskId: string, masks: Mask[], p: Partial<Card> = {}) =>
  card({ id, type: 'image', noteId: 'n', imageId: 'img', maskId, masks, lapsesSinceEdit: 3, ...p })

describe('planOcclusionNote', () => {
  it('new image: one card per box or group, and the note doc; cards carry no boxes', () => {
    const masks = [box('a'), box('k1', { group: 'g1' }), box('k2', { group: 'g1' })]
    const plan = planOcclusionNote([], 'n', data(masks), 5)
    expect(plan.create.map((c) => c.maskId)).toEqual(['a', 'g:g1'])
    expect(plan.create.every((c) => !('masks' in c) && !('prompt' in c) && c.noteId === 'n' && c.imageId === 'img')).toBe(true)
    expect(plan.note).toMatchObject({ id: 'n', type: 'image', masks, occlusionMode: 'hideAll', createdAt: 5 })
    expect(plan.note).not.toHaveProperty('locate')
  })

  it('"where is …?" cards for labelled targets only, keyed apart from the "name it" cards', () => {
    const masks = [box('a'), box('b', { label: '' })]
    const plan = planOcclusionNote([], 'n', data(masks, { locate: true, revealStyle: 'image' }))
    expect(plan.create.map((c) => `${c.direction ?? 'name'}:${c.maskId}`)).toEqual(['name:a', 'name:b', 'locate:a'])
    expect(plan.note?.locate).toBe(true)
    // Turning it off later removes only the locate cards.
    const existing = [imageCard('1', 'a', masks), imageCard('2', 'b', masks), imageCard('3', 'a', masks, { direction: 'locate' })]
    const off = planOcclusionNote(existing, 'n', data(masks))
    expect(off.remove).toEqual(['3'])
    expect(off.create).toEqual([])
  })

  it('an older image (masks on every card, no note doc) keeps every card and its progress', () => {
    const masks = [box('a'), box('b')]
    const old = [imageCard('1', 'a', masks, { occlusionMode: 'hideOne', prompt: 'Q', maskIndex: 0 }), imageCard('2', 'b', masks, { maskIndex: 1 })]
    const plan = planOcclusionNote(old, 'n', data(masks))
    expect(plan.create).toEqual([])
    expect(plan.remove).toEqual([])
    expect(plan.update.map((u) => u.id)).toEqual(['1', '2'])
    // Nothing about the boxes changed: no leech reset.
    expect(plan.update.every((u) => !('lapsesSinceEdit' in u.patch))).toBe(true)
    expect(plan.note?.masks).toEqual(masks)
  })

  it('grouping two boxes: the group takes over one of their cards (progress kept), the other goes', () => {
    const masks = [box('a'), box('b'), box('c')]
    const before = [imageCard('1', 'a', masks, { mastery: 4 }), imageCard('2', 'b', masks), imageCard('3', 'c', masks)]
    const grouped = [box('a', { group: 'g' }), box('b', { group: 'g' }), box('c')]
    const plan = planOcclusionNote(before, 'n', data(grouped))
    expect(plan.create).toEqual([])
    expect(plan.update.find((u) => u.patch.maskId === 'g:g')?.id).toBe('1')
    expect(plan.update.find((u) => u.patch.maskId === 'g:g')?.patch.lapsesSinceEdit).toBe(0)
    expect(plan.update.find((u) => u.id === '3')?.patch.lapsesSinceEdit).toBeUndefined()
    expect(plan.remove).toEqual(['2'])
  })

  it('ungrouping: each box gets a card; the group card stays with one of them', () => {
    const grouped = [box('a', { group: 'g' }), box('b', { group: 'g' })]
    const before = [imageCard('1', 'g:g', grouped)]
    const plan = planOcclusionNote(before, 'n', data([box('a'), box('b')]))
    expect(plan.update.map((u) => [u.id, u.patch.maskId])).toEqual([['1', 'a']])
    expect(plan.create.map((c) => c.maskId)).toEqual(['b'])
    expect(plan.remove).toEqual([])
  })

  it('resets the leech count when its box, hint or note changes, not when another box changes', () => {
    const masks = [box('a'), box('b')]
    const before = [imageCard('1', 'a', masks), imageCard('2', 'b', masks)]
    const plan = planOcclusionNote(before, 'n', data([box('a', { hint: 'שריר' }), box('b', { x: 0.5 })]))
    expect(plan.update.find((u) => u.id === '1')?.patch.lapsesSinceEdit).toBe(0)
    expect(plan.update.find((u) => u.id === '2')?.patch.lapsesSinceEdit).toBe(0)
    const same = planOcclusionNote(before, 'n', data([box('a'), box('b')], { extra: 'more', prompt: 'other' }))
    expect(same.update.every((u) => !('lapsesSinceEdit' in u.patch))).toBe(true)
  })
})

describe('planCardDeletion', () => {
  const masks = [box('a'), box('b'), box('k1', { group: 'g' }), box('k2', { group: 'g' })]
  const cards = [
    imageCard('1', 'a', masks),
    imageCard('2', 'b', masks),
    imageCard('3', 'g:g', masks),
    imageCard('4', 'a', masks, { direction: 'locate' }),
    card({ id: 'x', type: 'basic' }),
  ]

  it('with a note doc: the box leaves the note so the editor does not bring it back', () => {
    const plan = planCardDeletion([cards[1]], cards, new Set(['n']))
    expect(plan.cards).toEqual(['2'])
    expect(plan.notes).toEqual([{ id: 'n', masks: [masks[0], masks[2], masks[3]] }])
    expect(plan.cardMasks).toEqual([])
    expect(plan.images).toEqual([])
  })

  it('a box still asked by its other-direction card stays; wholeTarget takes both', () => {
    expect(planCardDeletion([cards[0]], cards, new Set(['n'])).notes).toEqual([])
    const both = planCardDeletion([cards[0]], cards, new Set(['n']), true)
    expect(both.cards.sort()).toEqual(['1', '4'])
    expect(both.notes[0].masks.map((m) => m.id)).toEqual(['b', 'k1', 'k2'])
  })

  it('a group card takes all its boxes', () => {
    const plan = planCardDeletion([cards[2]], cards, new Set(['n']))
    expect(plan.notes[0].masks.map((m) => m.id)).toEqual(['a', 'b'])
  })

  it('the last cards of an image: the note doc and the image go', () => {
    const image = cards.slice(0, 4)
    const plan = planCardDeletion(image, cards, new Set(['n']))
    expect(plan.deleteNotes).toEqual(['n'])
    expect(plan.images).toEqual(['img'])
    expect(plan.notes).toEqual([])
  })

  it('an older image without a note doc: the remaining cards get the shorter box list', () => {
    const old = [box('a'), box('b'), box('c')]
    const legacy = [imageCard('1', 'a', old, { maskIndex: 0 }), imageCard('2', 'b', old, { maskIndex: 1 }), imageCard('3', 'c', old, { maskIndex: 2 })]
    const plan = planCardDeletion([legacy[1]], legacy, new Set())
    expect(plan.notes).toEqual([])
    expect(plan.cardMasks).toEqual([
      { id: '1', maskId: 'a', masks: [old[0], old[2]] },
      { id: '3', maskId: 'c', masks: [old[0], old[2]] },
    ])
  })

  it('an image another note still uses is kept', () => {
    const other = imageCard('o', 'z', [box('z')], { noteId: 'n2' })
    const plan = planCardDeletion(cards.slice(0, 4), [...cards, other], new Set(['n', 'n2']))
    expect(plan.images).toEqual([])
  })

  it('cloze and basic cards are deleted alone', () => {
    const cz = [card({ id: 'c1', type: 'cloze', noteId: 't', clozeIndex: 1 }), card({ id: 'c2', type: 'cloze', noteId: 't', clozeIndex: 2 })]
    const plan = planCardDeletion([cz[0]], cz, new Set())
    expect(plan).toEqual({ cards: ['c1'], notes: [], deleteNotes: [], cardMasks: [], images: [] })
  })
})

describe('repairing an image left half-moved to its note doc', () => {
  const boxes: Mask[] = [
    { id: 'm1', x: 0, y: 0, w: 0.1, h: 0.1, label: 'A' },
    { id: 'm2', x: 0.3, y: 0, w: 0.1, h: 0.1, label: 'B' },
    { id: 'm3', x: 0.6, y: 0, w: 0.1, h: 0.1, label: 'C' },
  ]
  const note: ImageNote = {
    id: 'n',
    type: 'image',
    imageId: 'img',
    masks: boxes,
    occlusionMode: 'hideAll',
    revealStyle: 'label',
    prompt: 'מה?',
    tags: ['t'],
    createdAt: 5,
  }
  // The crash left the old cards with their own copy of the (two) old boxes, and no card for m3.
  const raw = [
    card({ id: 'c1', type: 'image', noteId: 'n', imageId: 'img', maskId: 'm1', masks: boxes.slice(0, 2), mastery: 3 }),
    card({ id: 'c2', type: 'image', noteId: 'n', imageId: 'img', maskId: 'm2', masks: boxes.slice(0, 2) }),
    card({ id: 'other', type: 'image', noteId: 'fine', imageId: 'img2', maskId: 'x' }),
  ]

  it('finds notes whose cards still carry boxes', () => {
    const fine: ImageNote = { ...note, id: 'fine' }
    expect(halfMovedNotes(raw, [note, fine]).map((x) => x.id)).toEqual(['n'])
  })

  it('creates the missing card and keeps the existing ones (and their progress)', () => {
    // The store merges the note into the cards before planning.
    const merged = raw.map((c) => (c.noteId === 'n' ? { ...c, masks: boxes } : c))
    const plan = planNoteRepair(note, merged)
    expect(plan.create.map((c) => c.maskId)).toEqual(['m3'])
    expect(plan.update.map((u) => u.id).sort()).toEqual(['c1', 'c2'])
    expect(plan.update.every((u) => !('lapsesSinceEdit' in u.patch))).toBe(true)
    expect(plan.remove).toEqual([])
    expect(plan.note?.id).toBe('n')
  })
})

describe('"hide only" boxes', () => {
  const boxes: Mask[] = [
    { id: 'a', x: 0, y: 0, w: 0.1, h: 0.1, label: 'A' },
    { id: 'x', x: 0.2, y: 0, w: 0.1, h: 0.1, label: '', cover: true },
    { id: 'b', x: 0.4, y: 0, w: 0.1, h: 0.1, label: 'B' },
  ]
  const data: ImageNoteData = { imageId: 'img', masks: boxes, occlusionMode: 'hideAll', revealStyle: 'label', prompt: '', tags: [] }

  it('get no card of their own', () => {
    expect(planOcclusionNote([], 'n', data).create.map((c) => c.maskId)).toEqual(['a', 'b'])
  })

  it('making a box "hide only" removes its card', () => {
    const cards = [card({ id: 'ca', type: 'image', noteId: 'n', maskId: 'a', masks: boxes }), card({ id: 'cx', type: 'image', noteId: 'n', maskId: 'x', masks: boxes })]
    expect(planOcclusionNote(cards, 'n', data).remove).toEqual(['cx'])
  })

  it('stay on the image when a card is deleted', () => {
    const cards = ['a', 'b'].map((k) => card({ id: 'c' + k, type: 'image', noteId: 'n', imageId: 'img', maskId: k, masks: boxes }))
    const plan = planCardDeletion([cards[1]], cards, new Set(['n']))
    expect(plan.notes[0].masks.map((m) => m.id)).toEqual(['a', 'x'])
  })
})

describe('answer picture on cloze cards', () => {
  it('every cloze card of the text carries the picture', () => {
    const plan = planClozeNote([], 'n', { text: '{{c1::a}} {{c2::b}}', back: '', tags: [], imageId: 'pic' })
    expect(plan.create.every((c) => c.imageId === 'pic')).toBe(true)
  })

  it('deleting a basic card with a picture deletes the picture', () => {
    const c = card({ id: 'b1', imageId: 'pic' })
    expect(planCardDeletion([c], [c], new Set()).images).toEqual(['pic'])
  })
})
