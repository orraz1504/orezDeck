import { describe, expect, it } from 'vitest'
import { mergeRecent, orderTags } from './recentTags'

describe('tag suggestions', () => {
  it('recently used first, then by newest card', () => {
    const cards = [
      { tags: ['לב', 'כליה'], createdAt: 1 },
      { tags: ['ריאה'], createdAt: 5 },
      { tags: ['כליה'], createdAt: 3 },
    ]
    expect(orderTags(cards, [])).toEqual(['ריאה', 'כליה', 'לב'])
    expect(orderTags(cards, ['לב'])).toEqual(['לב', 'ריאה', 'כליה'])
    // A recent tag whose cards are gone is still offered.
    expect(orderTags(cards, ['מוח'])[0]).toBe('מוח')
  })

  it('saving moves the tags to the front, the last one of the card first', () => {
    expect(mergeRecent(['a', 'b', 'c'], ['c', 'd'])).toEqual(['d', 'c', 'a', 'b'])
    expect(mergeRecent([], ['x'])).toEqual(['x'])
    expect(mergeRecent(Array.from({ length: 40 }, (_, i) => `t${i}`), ['new'])).toHaveLength(30)
  })
})
