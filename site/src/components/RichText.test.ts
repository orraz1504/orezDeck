import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { RichText } from './RichText'

// KaTeX isn't loaded in tests: formulas render as their source, which is enough to check the order.
vi.mock('../lib/katexLoader', () => ({ getKatex: () => null, useKatexReady: () => {} }))

const html = (text: string, cloze?: { active: number; revealed: boolean }) => renderToStaticMarkup(createElement(RichText, { text, cloze }))
const runs = (h: string) => h.match(/class="math-run"/g)?.length ?? 0

describe('RichText — math runs in RTL text', () => {
  it('groups the pieces of one equation, including a hidden cloze', () => {
    const h = html('קידומות: $m = $ {{c1::$10^{-3}$}}, $\\mu = $ {{c2::$10^{-6}$}}', { active: 1, revealed: false })
    expect(runs(h)).toBe(2)
    // The blank sits inside the first LTR run, after "m =".
    expect(h).toMatch(/<span dir="ltr" class="math-run">.*m =.*cloze--blank.*?<\/span><\/span>,/)
  })

  it('groups math joined by a plain-text operator', () => {
    expect(runs(html('{{c1::$m$}} = $10^{-3}$'))).toBe(1)
  })

  it('does not group across commas or words', () => {
    expect(runs(html('$a$, $b$ וגם $c$'))).toBe(0)
  })

  it('does not group a cloze that holds words', () => {
    expect(runs(html('$x =$ {{c1::מהירות}}'))).toBe(0)
  })
})

describe('RichText — direction and arrows', () => {
  it('lays out a Hebrew sentence that starts with English as RTL', () => {
    expect(html('DNA הוא החומר התורשתי')).toContain('<p dir="rtl">')
  })

  it('lays out English text as LTR', () => {
    expect(html('The powerhouse of the cell')).toContain('<p dir="ltr">')
  })

  it('mirrors arrows in a Hebrew chain, including inside a revealed cloze', () => {
    const h = html('גליקוליזה → {{c1::פירובט → אצטיל}} → מעגל קרבס', { active: 1, revealed: true })
    expect(h).not.toContain('→')
    expect(h.match(/←/g)?.length).toBe(3)
  })

  it('mirrors arrows around a hidden cloze', () => {
    const h = html('{{c1::גליקוליזה}} → פירובט → {{c2::מעגל קרבס}}', { active: 2, revealed: false })
    expect(h).not.toContain('→')
    expect(h).toContain('cloze--blank')
  })

  it('keeps arrows between formulas in one LTR run, unflipped', () => {
    const h = html('התגובה: $A$ → $B$')
    expect(runs(h)).toBe(1)
    expect(h).toContain('→')
  })

  it('keeps an English chain after a colon LTR', () => {
    expect(html('הזרימה: DNA → RNA').replace(/[\u200E\u200F]/g, '')).toContain('DNA → RNA')
  })

  it('lays out a hidden-cloze chain the same way on both sides', () => {
    const text = 'DNA → RNA → {{c1::חלבון}}'
    expect(html(text, { active: 1, revealed: false })).not.toContain('→')
    expect(html(text, { active: 1, revealed: true })).not.toContain('→')
  })

  it('gives each list item its own direction', () => {
    const h = html('- ATP נוצר במיטוכונדריה\n- Krebs cycle')
    expect(h).toContain('<ul dir="rtl">')
    expect(h).toContain('<li dir="rtl">')
    expect(h).toContain('<li dir="ltr">')
  })
})
