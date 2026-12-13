import { describe, expect, it } from 'vitest'
import { answerItems, awayLimit, itemsIn, judgeTime, loadLimit, nextAverage, nextGlobal, seedGlobal, slowLimit } from './answerTime'
import { STUDY } from './studyConfig'

const S = 1000

describe('itemsIn: how much an answer asks to recall', () => {
  it('list lines, plain lines, comma parts', () => {
    expect(itemsIn('- a\n- b\n- c\n- d\n- e\n- f')).toBe(6)
    expect(itemsIn('1. a\n2. b\n3) c')).toBe(3)
    expect(itemsIn('אחד\nשניים')).toBe(2)
    expect(itemsIn('נתרן, אשלגן, סידן; מגנזיום')).toBe(4)
    expect(itemsIn('Aorta')).toBe(1)
    expect(itemsIn('')).toBe(1)
    expect(itemsIn(undefined)).toBe(1)
  })

  it('a list with a heading line counts its items', () => {
    expect(itemsIn('הגורמים:\n- a\n- b\n- c')).toBe(3)
  })

  it('numbers, math and long prose are not lists', () => {
    expect(itemsIn('1,000 mL')).toBe(1)
    expect(itemsIn('$f(x, y) = x + y$')).toBe(1)
    expect(itemsIn('a, '.repeat(80) + 'b')).toBe(1)
  })

  it('tables count their rows, not the separator', () => {
    expect(itemsIn('| a | b |\n|---|---|\n| 1 | 2 |')).toBe(2)
  })

  it('is capped', () => {
    expect(itemsIn(Array.from({ length: 40 }, (_, i) => `- ${i}`).join('\n'))).toBe(STUDY.maxAnswerItems)
  })

  it("cloze: only the card's own clozes count", () => {
    const text = '{{c1::a}} {{c1::b}} {{c2::x, y, z}}'
    expect(answerItems({ type: 'cloze', text, clozeIndex: 1 })).toBe(2)
    expect(answerItems({ type: 'cloze', text, clozeIndex: 2 })).toBe(3)
    expect(answerItems({ type: 'basic', back: '- a\n- b' })).toBe(2)
    expect(answerItems({ type: 'problem' })).toBe(1)
  })
})

describe('judgeTime', () => {
  it('a list of 6 answered in 50 s is not slow, even the first few times', () => {
    expect(loadLimit(6)).toBe(55 * S)
    expect(judgeTime({ answerMs: 50 * S, items: 6 }).verdict).toBe('first')
    expect(judgeTime({ answerMs: 50 * S, items: 6, typicalMs: 50 * S, globalMs: 8 * S }).verdict).toBe('ok')
  })

  it('a card that always takes 70 s is normal at 70 s (no fixed cap)', () => {
    expect(judgeTime({ answerMs: 70 * S, items: 1, typicalMs: 70 * S, globalMs: 8 * S }).verdict).toBe('ok')
    expect(judgeTime({ answerMs: 110 * S, items: 1, typicalMs: 70 * S, globalMs: 8 * S }).verdict).toBe('slow')
  })

  it('a usually fast card answered slowly is slow', () => {
    expect(slowLimit({ items: 1, typicalMs: 6 * S })).toBe(15 * S)
    expect(judgeTime({ answerMs: 25 * S, items: 1, typicalMs: 6 * S, globalMs: 8 * S }).verdict).toBe('slow')
    expect(judgeTime({ answerMs: 12 * S, items: 1, typicalMs: 6 * S, globalMs: 8 * S }).verdict).toBe('ok')
  })

  it('phone put down for 5 minutes: away, compared with the average over all cards', () => {
    expect(judgeTime({ answerMs: 5 * 60 * S, items: 1, typicalMs: 6 * S, globalMs: 8 * S })).toEqual({ verdict: 'away' })
    // Away needs BOTH: far beyond the card's normal time and far beyond the all-cards average.
    expect(awayLimit({ items: 1, typicalMs: 6 * S, globalMs: 8 * S })).toBe(48 * S)
    expect(awayLimit({ items: 1, typicalMs: 6 * S, globalMs: 20 * S })).toBe(120 * S)
    expect(awayLimit({ items: 6, typicalMs: 50 * S, globalMs: 8 * S })).toBe(165 * S)
    // No average yet: 2 minutes.
    expect(awayLimit({ items: 1, typicalMs: 6 * S })).toBe(2 * 60 * S)
    expect(awayLimit({ items: 1, typicalMs: 1 * S, globalMs: 1 * S })).toBe(STUDY.awayMinMs)
  })

  it("an away answer doesn't change the card's normal time", () => {
    expect(judgeTime({ answerMs: 10 * 60 * S, typicalMs: 6 * S, globalMs: 8 * S }).typicalMs).toBeUndefined()
  })

  it('untimed answers are not judged', () => {
    expect(judgeTime({ typicalMs: 5 * S })).toEqual({ verdict: 'untimed' })
  })
})

describe('averages', () => {
  it('follow new answers gradually; one outlier moves them only a little', () => {
    expect(nextAverage(undefined, 12_345, 0.3, 2)).toBe(12_345)
    expect(nextAverage(10 * S, 20 * S, 0.3, 2)).toBe(13 * S)
    // 100 s against a 10 s normal counts as 20 s at most.
    expect(nextAverage(10 * S, 100 * S, 0.3, 2)).toBe(13 * S)
    expect(nextAverage(10 * S, 0, 0.3, 2)).toBe(7 * S)
  })

  it('the all-cards average moves slowly and starts from the median of the cards', () => {
    expect(nextGlobal(10 * S, 20 * S)).toBe(10_500)
    expect(nextGlobal(undefined, 9 * S)).toBe(9 * S)
    expect(seedGlobal([1, 2, 3, 4, 100, undefined])).toBe(3)
    expect(seedGlobal([1, 2, 3])).toBeUndefined()
  })
})
