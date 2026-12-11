import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Card, Mask } from '../lib/types'

vi.mock('../data/store', () => {
  const img = { src: 'data:image/webp;base64,AAAA', width: 1000, height: 800, loading: false, missing: false }
  return { useImage: () => img, useHiresImage: () => img }
})
vi.mock('../lib/useMedia', () => ({ useMedia: () => false, useIsDesktop: () => true }))
vi.mock('../lib/katexLoader', () => ({ getKatex: () => null, useKatexReady: () => {} }))

const { CardFace } = await import('./CardFace')

const box = (id: string, p: Partial<Mask> = {}): Mask => ({ id, x: 0.1, y: 0.1, w: 0.2, h: 0.1, label: id.toUpperCase(), ...p })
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
  imageId: 'i',
  ...p,
})
const study = (p = {}) => ({ attempt: {}, setAttempt: () => {}, submit: () => {}, ...p })
const html = (c: Card, revealed = false, s?: object) => renderToStaticMarkup(createElement(CardFace, { card: c, revealed, image: s as never }))
const count = (h: string, cls: string) => h.split(`occ-mask--${cls}"`).length - 1

describe('image card face', () => {
  it('an older card (boxes on the card, hide one) renders as before', () => {
    const legacy = card({ maskId: 'b', masks: [box('a'), box('b'), box('c')], occlusionMode: 'hideOne', prompt: 'מה זה?' })
    const q = html(legacy)
    expect(count(q, 'target')).toBe(1)
    expect(count(q, 'other')).toBe(0)
    expect(q).toContain('מה זה?')
    expect(q).not.toContain('הסתר אחד') // no mode label on the study face
  })

  it('hide one: boxes already asked this session stay covered', () => {
    const c = card({ maskId: 'b', masks: [box('a'), box('b'), box('c')], occlusionMode: 'hideOne' })
    expect(count(html(c, false, study({ covered: new Set(['a']) })), 'other')).toBe(1)
  })

  it('a group hides all its boxes; the hint is written in them', () => {
    const c = card({ maskId: 'g:k', masks: [box('k1', { group: 'k', hint: 'איבר' }), box('x'), box('k2', { group: 'k' })], occlusionMode: 'hideAll' })
    const q = html(c)
    expect(count(q, 'target')).toBe(2)
    expect(count(q, 'other')).toBe(1)
    expect(q).toContain('איבר')
  })

  it('answer: the label in its box when it fits, the note and the image explanation below', () => {
    const c = card({ maskId: 'a', masks: [box('a', { label: 'Aorta', note: 'הכי **גדול**' }), box('b')], occlusionMode: 'hideAll', extra: 'הסבר כללי' })
    const a = html(c, true, study())
    expect(count(a, 'revealed')).toBe(1)
    expect(a).toContain('הכי')
    expect(a).toContain('הסבר כללי')
    expect(a).toContain('הצגת כל התמונה')
  })

  it('"where is …?": every box covered alike, the prompt names the label', () => {
    const c = card({ maskId: 'a', direction: 'locate', masks: [box('a', { label: 'Aorta' }), box('b')], occlusionMode: 'hideOne' })
    const q = html(c, false, study())
    expect(count(q, 'target')).toBe(0)
    expect(count(q, 'other')).toBe(2)
    expect(q).toContain('איפה Aorta?')
    const a = html(c, true, study({ attempt: { tap: { x: 0.15, y: 0.15 } } }))
    expect(a).toContain('occ-tap--hit')
    expect(a).toContain('בול')
  })

  it('typed answer: an input on the question side, the verdict on the answer side', () => {
    const c = card({ maskId: 'a', typeAnswer: true, masks: [box('a', { label: 'Aorta' })], occlusionMode: 'hideAll' })
    expect(html(c, false, study())).toContain('<input')
    expect(html(c)).not.toContain('<input') // editor preview: no study state
    expect(html(c, true, study({ attempt: { typed: 'aort' } }))).toContain('כמעט')
  })
})

describe('"hide only" boxes and answer pictures', () => {
  it('a cover box stays covered on both sides, even in hide-one mode', () => {
    const c = card({ maskId: 'a', masks: [box('a'), box('x', { cover: true }), box('b')], occlusionMode: 'hideOne' })
    expect(count(html(c), 'other')).toBe(1)
    expect(count(html(c, true), 'other')).toBe(1)
  })

  it('a basic card shows its picture on the answer side only', () => {
    const c = card({ type: 'basic', front: 'מה זה?', back: 'לב', imageId: 'pic' })
    expect(html(c)).not.toContain('answer-img')
    expect(html(c, true)).toContain('answer-img')
  })

  it('a cloze card shows its picture on the answer side', () => {
    const c = card({ type: 'cloze', text: 'ה-{{c1::לב}} שואב דם', clozeIndex: 1, imageId: 'pic' })
    expect(html(c, true)).toContain('answer-img')
  })
})
