import { deleteField } from 'firebase/firestore'
import { describe, expect, it, vi } from 'vitest'
import type { Card } from '../lib/types'

vi.mock('../firebase', () => ({ auth: {}, db: {}, googleProvider: {} }))
vi.mock('firebase/auth', () => ({ onAuthStateChanged: () => () => {}, signInWithPopup: vi.fn(), signOut: vi.fn() }))

const { withMaskIndex } = await import('./store')

describe('withMaskIndex', () => {
  const masks = [
    { id: 'a', x: 0, y: 0, w: 0.1, h: 0.1, label: 'A' },
    { id: 'b', x: 0.5, y: 0.5, w: 0.1, h: 0.1, label: 'B' },
  ]

  it('adds the index of the card’s own box', () => {
    expect(withMaskIndex<Partial<Card>>({ masks, maskId: 'b' }).maskIndex).toBe(1)
  })

  it('leaves a patch that removes the boxes alone (an older image moving to a note doc)', () => {
    // Used to throw "c.masks.findIndex is not a function", so the cards of a migrated image were never written.
    const patch = { maskId: 'a', masks: deleteField(), maskIndex: deleteField() } as never
    expect(() => withMaskIndex(patch)).not.toThrow()
    expect(withMaskIndex(patch)).toBe(patch)
  })
})
