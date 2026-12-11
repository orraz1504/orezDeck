import { describe, expect, it } from 'vitest'
import { backupFileName, cleanCard, cleanImage, cleanNote, parseBackup } from './backup'

const card = { type: 'basic', tags: ['a'], createdAt: 1767225600000, mastery: 3, lapses: 1, seenInRound: 2, lastSeen: 1767225600000, lastRating: 'good', front: 'q', back: 'a' }
const img = { data: 'data:image/webp;base64,AAAA', width: 10, height: 10 }
const backup = (over: object = {}) => JSON.stringify({ app: 'kartisiyot', version: 1, exportedAt: 1, decks: [{ name: 'D', roundNumber: 2, cards: [card] }], images: { i1: img }, ...over })

describe('backup', () => {
  it('round-trips a valid backup with progress', () => {
    const b = parseBackup(backup())
    expect(b.decks[0]).toMatchObject({ name: 'D', roundNumber: 2 })
    expect(b.decks[0].cards[0]).toMatchObject({ mastery: 3, lapses: 1, lastRating: 'good', front: 'q' })
    expect(b.images.i1).toEqual(img)
  })

  it('drops unknown fields and invalid cards', () => {
    expect(cleanCard({ ...card, evil: '<script>' })).not.toHaveProperty('evil')
    expect(cleanCard({ ...card, mastery: 9 })).toBeNull()
    expect(cleanCard({ ...card, type: 'html' })).toBeNull()
    expect(cleanCard({ ...card, front: 'x'.repeat(20_001) })?.front).toBeUndefined()
    const b = parseBackup(backup({ decks: [{ name: 'D', cards: [card, { ...card, mastery: -1 }] }] }))
    expect(b.decks[0].cards).toHaveLength(1)
    expect(b.skippedCards).toBe(1)
  })

  it('accepts only WebP/JPEG data URLs for images', () => {
    expect(cleanImage(img)).toEqual(img)
    expect(cleanImage({ ...img, data: 'data:image/svg+xml;base64,AAAA' })).toBeNull()
    expect(cleanImage({ ...img, data: 'javascript:alert(1)' })).toBeNull()
    expect(cleanImage({ ...img, width: 0 })).toBeNull()
  })

  it('rejects files that are not backups', () => {
    expect(() => parseBackup('nope')).toThrow()
    expect(() => parseBackup('{"app":"other","decks":[]}')).toThrow()
    expect(() => parseBackup(backup({ version: 99 }))).toThrow()
  })

  it('names files by date', () => {
    expect(backupFileName(new Date(2026, 10, 11))).toBe('kartisiyot-backup-2026-11-11.json')
  })
})

describe('image cards in backups', () => {
  const imageCard = { ...card, type: 'image', imageId: 'i1', maskId: 'm2', masks: [{ id: 'm1', x: 0.1, y: 0.1, w: 0.1, h: 0.1, label: 'A', source: 'ocr' }, { id: 'm2', x: 0.3, y: 0.3, w: 0.1, h: 0.1, label: 'x'.repeat(300), source: 'evil' }] }

  it('keeps a valid source, drops an invalid one, caps labels, and sets maskIndex', () => {
    const c = cleanCard(imageCard)!
    expect(c.masks![0].source).toBe('ocr')
    expect(c.masks![1].source).toBeUndefined()
    expect(c.masks![1].label).toHaveLength(200)
    expect(c.maskIndex).toBe(1)
  })

  it("skips an image card whose own mask isn't in its masks", () => {
    expect(cleanCard({ ...imageCard, maskId: 'nope' })).toBeNull()
  })
})

describe('version 2: image notes and zoom copies', () => {
  const note = {
    id: 'n1',
    type: 'image',
    imageId: 'i1',
    masks: [{ id: 'm1', x: 0.1, y: 0.1, w: 0.1, h: 0.1, label: 'A', source: 'ocr', hint: 'שריר', note: 'x', group: 'g', evil: 1 }],
    occlusionMode: 'hideAll',
    revealStyle: 'image',
    prompt: 'P',
    extra: 'E',
    locate: true,
    typeAnswer: 'yes',
    tags: ['t'],
    createdAt: 5,
  }
  const noteCard = { ...card, type: 'image', imageId: 'i1', noteId: 'n1', maskId: 'g:g', direction: 'locate' }

  it('restores notes with their cards (cards without masks, with direction)', () => {
    const b = parseBackup(JSON.stringify({ app: 'kartisiyot', version: 2, exportedAt: 1, decks: [{ name: 'D', roundNumber: 1, cards: [noteCard], notes: [note] }], images: {} }))
    expect(b.decks[0].cards[0]).toMatchObject({ maskId: 'g:g', direction: 'locate', noteId: 'n1' })
    expect(b.decks[0].cards[0]).not.toHaveProperty('masks')
    const n = b.decks[0].notes[0]
    expect(n).toMatchObject({ id: 'n1', imageId: 'i1', extra: 'E', locate: true, occlusionMode: 'hideAll' })
    expect(n).not.toHaveProperty('typeAnswer') // only a real true counts
    expect(n.masks[0]).toEqual({ id: 'm1', x: 0.1, y: 0.1, w: 0.1, h: 0.1, label: 'A', source: 'ocr', hint: 'שריר', note: 'x', group: 'g' })
  })

  it('skips broken notes; version 1 files have none', () => {
    expect(cleanNote({ ...note, masks: [] })).toBeNull()
    expect(cleanNote({ ...note, imageId: 42 })).toBeNull()
    expect(parseBackup(backup()).decks[0].notes).toEqual([])
  })

  it('keeps a valid zoom copy and drops a bad one without losing the image', () => {
    const hires = { data: 'data:image/webp;base64,BBBB', width: 20, height: 20 }
    expect(cleanImage({ ...img, hires })).toEqual({ ...img, hires })
    expect(cleanImage({ ...img, hires: { ...hires, data: 'javascript:1' } })).toEqual(img)
  })
})
