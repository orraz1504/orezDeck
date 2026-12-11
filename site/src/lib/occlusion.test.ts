import { describe, expect, it } from 'vitest'
import { groupKey, hitTarget, labelFits, noteOfCard, suggestImageRating, targetLabel, targetMasks, targetNumber, targetsOf, wantsTyping, withNote } from './occlusion'
import type { Card, ImageNote, Mask } from './types'

const m = (id: string, p: Partial<Mask> = {}): Mask => ({ id, x: 0.1, y: 0.1, w: 0.1, h: 0.05, label: id.toUpperCase(), ...p })
const card = (p: Partial<Card>): Card => ({
  id: 'c',
  type: 'image',
  tags: [],
  createdAt: 1,
  mastery: 0,
  lastSeen: null,
  lapses: 0,
  seenInRound: 0,
  lastRating: null,
  ...p,
})

describe('targets', () => {
  const masks = [m('a'), m('k1', { group: 'kid', label: 'Kidney' }), m('b'), m('k2', { group: 'kid', label: 'Kidney' })]

  it('one target per box or group, in order of first box', () => {
    expect(targetsOf(masks).map((t) => t.key)).toEqual(['a', 'g:kid', 'b'])
    expect(targetsOf(masks)[1].label).toBe('Kidney')
    expect(groupKey(masks[1])).toBe('g:kid')
  })

  it('finds the boxes of a key; a box id that joined a group still finds its box', () => {
    expect(targetMasks(masks, 'g:kid').map((x) => x.id)).toEqual(['k1', 'k2'])
    expect(targetMasks(masks, 'k1').map((x) => x.id)).toEqual(['k1'])
    expect(targetMasks(masks, 'nope')).toEqual([])
    expect(targetMasks(undefined, 'a')).toEqual([])
  })

  it('numbers targets 1…n', () => {
    expect(targetNumber(masks, 'a')).toBe(1)
    expect(targetNumber(masks, 'g:kid')).toBe(2)
    expect(targetNumber(masks, 'b')).toBe(3)
    expect(targetNumber(masks, 'k2')).toBe(2)
  })

  it('a group label joins distinct labels', () => {
    expect(targetLabel([m('x', { label: 'Kidney' }), m('y', { label: 'Kidney ' }), m('z', { label: 'Ureter' })])).toBe('Kidney / Ureter')
  })
})

describe('notes and older cards', () => {
  const note: ImageNote = {
    id: 'n1',
    type: 'image',
    imageId: 'img2',
    masks: [m('a', { label: 'New' })],
    occlusionMode: 'hideAll',
    revealStyle: 'image',
    prompt: 'P',
    extra: 'E',
    locate: true,
    tags: ['t'],
    createdAt: 1,
  }

  it('an older card (masks on the card, no note doc) renders from its own fields', () => {
    const old = card({ noteId: 'n1', imageId: 'img1', maskId: 'a', masks: [m('a', { label: 'Old' })], occlusionMode: 'hideOne', prompt: 'Q' })
    expect(withNote(old, undefined)).toBe(old)
    expect(noteOfCard(old)).toMatchObject({ imageId: 'img1', occlusionMode: 'hideOne', prompt: 'Q', revealStyle: 'label' })
    expect(targetLabel(targetMasks(old.masks, old.maskId))).toBe('Old')
  })

  it('a note doc wins over what the card carries', () => {
    const c = withNote(card({ noteId: 'n1', maskId: 'a', masks: [m('a', { label: 'Old' })] }), note)
    expect(c.masks?.[0].label).toBe('New')
    expect(c.imageId).toBe('img2')
    expect(c.extra).toBe('E')
    expect(c.locate).toBe(true)
  })

  it('withNote leaves other card types alone', () => {
    const basic = card({ type: 'basic', front: 'q' })
    expect(withNote(basic, note)).toBe(basic)
  })
})

describe('taps, typing and suggestions', () => {
  it('a tap counts inside the box, with a little slack', () => {
    const box = [{ x: 0.5, y: 0.5, w: 0.1, h: 0.1 }]
    expect(hitTarget(box, { x: 0.55, y: 0.55 })).toBe(true)
    expect(hitTarget(box, { x: 0.61, y: 0.55 })).toBe(true)
    expect(hitTarget(box, { x: 0.7, y: 0.55 })).toBe(false)
  })

  it('suggests "good" for a hit, "again" for a miss, nothing without a tap', () => {
    const c = card({ direction: 'locate', maskId: 'a', masks: [m('a', { x: 0.5, y: 0.5, w: 0.1, h: 0.1 })] })
    expect(suggestImageRating(c, { tap: { x: 0.55, y: 0.55 } })).toBe('good')
    expect(suggestImageRating(c, { tap: { x: 0.1, y: 0.9 } })).toBe('again')
    expect(suggestImageRating(c, {})).toBeUndefined()
  })

  it('typed answers: only when the setting is on and the target has a label', () => {
    const c = card({ typeAnswer: true, maskId: 'a', masks: [m('a', { label: 'Aorta' })] })
    expect(wantsTyping(c)).toBe(true)
    expect(suggestImageRating(c, { typed: 'aorta' })).toBe('good')
    expect(suggestImageRating(c, { typed: 'aort' })).toBe('hard')
    expect(suggestImageRating(c, { typed: 'vein' })).toBe('again')
    expect(wantsTyping({ ...c, typeAnswer: false })).toBe(false)
    expect(wantsTyping({ ...c, masks: [m('a', { label: '' })] })).toBe(false)
    expect(wantsTyping({ ...c, direction: 'locate' })).toBe(false)
  })
})

describe('labelFits', () => {
  it('fits short labels in wide boxes, not long labels in small ones', () => {
    expect(labelFits('Aorta', 80, 24)).toBe(true)
    expect(labelFits('Superior vena cava', 40, 18)).toBe(false)
    expect(labelFits('Superior vena cava', 90, 40)).toBe(true)
    expect(labelFits('Aorta', 80, 10)).toBe(false)
    expect(labelFits('', 1, 1)).toBe(true)
  })
})
