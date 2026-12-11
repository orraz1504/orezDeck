import { describe, expect, it } from 'vitest'
import { guessDir, mirrorArrows as rawMirror, plainBidi } from './bidi'

/** Without the invisible direction marks, to compare the visible text. */
const strip = (s: string) => s.replace(/[\u200E\u200F]/g, '')
const mirrorArrows = (text: string, base: 'rtl' | 'ltr') => strip(rawMirror(text, base))

describe('guessDir', () => {
  it('treats a Hebrew sentence that opens with an English term as RTL', () => {
    expect(guessDir('DNA polymerase מוסיף נוקלאוטידים')).toBe('rtl')
    expect(guessDir('ATP הוא מטבע האנרגיה של התא.')).toBe('rtl')
  })
  it('keeps mostly-English text LTR', () => {
    expect(guessDir('The term שלום means peace in Hebrew')).toBe('ltr')
    expect(guessDir('mitochondria')).toBe('ltr')
  })
  it('returns undefined when there are no letters', () => {
    expect(guessDir('42 · 3.5')).toBeUndefined()
  })
})

describe('mirrorArrows', () => {
  it('flips arrows between Hebrew words so they point along the reading order', () => {
    expect(mirrorArrows('גליקוליזה → פירובט → מעגל קרבס', 'rtl')).toBe('גליקוליזה ← פירובט ← מעגל קרבס')
    expect(mirrorArrows('גורם ⇒ תוצאה', 'rtl')).toBe('גורם ⇐ תוצאה')
  })
  it('leaves arrows between English words alone, even in a Hebrew sentence', () => {
    expect(mirrorArrows('השרשרת: DNA → RNA → protein', 'rtl')).toBe('השרשרת: DNA → RNA → protein')
  })
  it('gives a chain that mixes Hebrew and English steps the paragraph direction', () => {
    expect(mirrorArrows('תא → tissue', 'rtl')).toBe('תא ← tissue')
    expect(mirrorArrows('הזרימה: DNA → RNA → חלבון', 'rtl')).toBe('הזרימה: DNA ← RNA ← חלבון')
  })
  it('pins each chain with marks: RLM for RTL chains, LRM for LTR ones', () => {
    expect(rawMirror('א → ב', 'rtl')).toBe('\u200Fא \u200F←\u200F ב\u200F')
    expect(rawMirror('הסדר: A → B.', 'rtl')).toBe('הסדר: \u200EA \u200E→\u200E B\u200E.')
  })
  it('splits chains at punctuation', () => {
    expect(mirrorArrows('א → ב, A → B', 'rtl')).toBe('א ← ב, A → B')
  })
  it('flips a Hebrew chain inside an LTR paragraph too', () => {
    expect(mirrorArrows('Order: תא → רקמה', 'ltr')).toBe('Order: תא ← רקמה')
    expect(mirrorArrows('cell → tissue', 'ltr')).toBe('cell → tissue')
  })
  it('lays out a chain of numbers in the paragraph direction', () => {
    expect(mirrorArrows('5 → 10', 'rtl')).toBe('5 ← 10')
    expect(mirrorArrows('5 → 10', 'ltr')).toBe('5 → 10')
  })
  it('plainBidi gives direction and display text', () => {
    expect(plainBidi('Krebs → ATP').dir).toBe('ltr')
    expect(strip(plainBidi('Krebs → ATP').text)).toBe('Krebs → ATP')
    expect(plainBidi('קלט → פלט').dir).toBe('rtl')
    expect(strip(plainBidi('קלט → פלט').text)).toBe('קלט ← פלט')
  })
})
