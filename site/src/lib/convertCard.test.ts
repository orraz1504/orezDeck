import { describe, expect, it } from 'vitest'
import { carryFields, detachCloze, staleKeys, type EditorFields } from './convertCard'
import { unwrapCloze } from './cloze'
import type { Card } from './types'

const fields = (f: Partial<EditorFields>): EditorFields => ({ front: '', back: '', text: '', variants: [{ front: '', steps: [{ title: '', body: '' }] }], ...f })
const card = (c: Partial<Card>): Card =>
  ({ id: 'c1', type: 'basic', tags: [], createdAt: 0, mastery: 2, lastSeen: null, lapses: 0, seenInRound: 1, lastRating: null, ...c }) as Card

describe('carryFields', () => {
  it('basic → cloze: the question becomes the text, the answer stays as the extra', () => {
    const out = carryFields('basic', 'cloze', fields({ front: 'Q?', back: 'A' }))
    expect(out.text).toBe('Q?')
    expect(out.back).toBe('A')
  })

  it("cloze → basic: own cloze hidden in the question, others shown; its answer first", () => {
    const out = carryFields('cloze', 'basic', fields({ text: 'The {{c1::heart}} pumps {{c2::blood}}', back: 'extra' }), 2)
    expect(out.front).toBe('The heart pumps […]')
    expect(out.back).toBe('blood\n\nextra')
  })

  it('basic → problem and back', () => {
    const p = carryFields('basic', 'problem', fields({ front: 'Q', back: 'A' }))
    expect(p.variants).toEqual([{ front: 'Q', steps: [{ title: '', body: 'A' }] }])
    const b = carryFields('problem', 'basic', fields({ front: '', variants: [{ front: 'n=36', steps: [{ title: 'H0', body: 'mu' }, { title: '', body: 'x' }] }] }))
    expect(b.front).toBe('n=36')
    expect(b.back).toBe('H0\nmu\n\nx')
  })

  it('never overwrites what is already filled, and same type is a no-op', () => {
    expect(carryFields('basic', 'cloze', fields({ front: 'Q', text: 'mine {{c1::x}}' })).text).toBe('mine {{c1::x}}')
    const v = [{ front: 'kept', steps: [] }]
    expect(carryFields('basic', 'problem', fields({ front: 'Q', variants: v })).variants).toBe(v)
    const f = fields({ front: 'Q' })
    expect(carryFields('basic', 'basic', f)).toBe(f)
  })
})

describe('staleKeys', () => {
  it("removes only the old type's fields the card stores", () => {
    expect(staleKeys(card({ type: 'cloze', text: 't', back: 'b', clozeIndex: 1, noteId: 'n' }), 'basic')).toEqual(['text', 'clozeIndex', 'noteId'])
    expect(staleKeys(card({ type: 'basic', front: 'f', back: 'b' }), 'cloze')).toEqual(['front'])
    expect(staleKeys(card({ type: 'basic', front: 'f', back: 'b' }), 'problem')).toEqual(['back'])
    expect(staleKeys(card({ type: 'problem', front: 'f', group: 'g', variants: [], lastVariant: 0 }), 'basic')).toEqual(['group', 'variants', 'lastVariant'])
    expect(staleKeys(card({ type: 'basic', front: 'f' }), 'basic')).toEqual([])
  })
})

describe('detachCloze', () => {
  it('unwraps the cloze in the other cards of the text only', () => {
    const text = 'a {{c1::b}} c {{c2::d::hint}} {{c1::e}}'
    expect(unwrapCloze(text, 1)).toBe('a b c {{c2::d::hint}} e')
    const c1 = card({ id: 'c1', type: 'cloze', noteId: 'n', clozeIndex: 1, text })
    const c2 = card({ id: 'c2', type: 'cloze', noteId: 'n', clozeIndex: 2, text })
    const other = card({ id: 'x', type: 'cloze', noteId: 'm', clozeIndex: 1, text })
    expect(detachCloze(c1, [c1, c2, other])).toEqual([{ id: 'c2', text: 'a b c {{c2::d::hint}} e' }])
    expect(detachCloze(card({ type: 'basic' }), [c1])).toEqual([])
  })
})
