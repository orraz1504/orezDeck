import { describe, expect, it } from 'vitest'
import { answerAlternatives, checkAnswer, editDistance, normalizeAnswer, suggestedForAnswer } from './answerMatch'

describe('normalizeAnswer', () => {
  it('drops niqqud, cantillation, case, punctuation and extra spaces', () => {
    expect(normalizeAnswer('  שְׁרִיר   הַדּוּ-רָאשִׁי ')).toBe('שריר הדו ראשי')
    expect(normalizeAnswer('Biceps  Brachii!')).toBe('biceps brachii')
    expect(normalizeAnswer('Café')).toBe('cafe')
  })
  it('folds Hebrew final letters', () => {
    expect(normalizeAnswer('לבבות ריאות דם')).toBe(normalizeAnswer('לבבות ריאות דמ'))
  })
})

describe('answerAlternatives', () => {
  it('splits on "/" and makes parenthesised parts optional', () => {
    expect(answerAlternatives('Atrium / Auricle')).toEqual(['atrium', 'auricle'])
    expect(answerAlternatives('Aorta (ascending)')).toEqual(['aorta ascending', 'aorta'])
  })
})

describe('checkAnswer', () => {
  it('English: exact, alternatives, optional parts', () => {
    expect(checkAnswer('aorta', 'Aorta')).toBe('correct')
    expect(checkAnswer('auricle', 'Atrium / Auricle')).toBe('correct')
    expect(checkAnswer('Aorta', 'Aorta (ascending)')).toBe('correct')
  })
  it('English: small slips are close, others wrong', () => {
    expect(checkAnswer('biceps brachi', 'Biceps brachii')).toBe('close')
    expect(checkAnswer('basementmembrane', 'basement membrane')).toBe('correct')
    expect(checkAnswer('basment membrane', 'basement membrane')).toBe('close')
    expect(checkAnswer('triceps', 'Biceps brachii')).toBe('wrong')
  })
  it('short answers must be exact', () => {
    expect(checkAnswer('A', 'A')).toBe('correct')
    expect(checkAnswer('B', 'A')).toBe('wrong')
    expect(checkAnswer('RNA', 'DNA')).toBe('wrong')
  })
  it('Hebrew: niqqud, final letters and slips', () => {
    expect(checkAnswer('אבי העורקים', 'אַבִי הָעוֹרְקִים')).toBe('correct')
    expect(checkAnswer('חדר שמאלי', 'חדר שמאל')).toBe('close')
    expect(checkAnswer('עלייה ימנית', 'חדר שמאלי')).toBe('wrong')
  })
  it('a group accepts any of its labels', () => {
    expect(checkAnswer('kidney', ['Kidney', 'Kidney'])).toBe('correct')
    expect(checkAnswer('ureter', ['Kidney', 'Ureter'])).toBe('correct')
  })
  it('empty or unlabelled', () => {
    expect(checkAnswer('  ', 'Aorta')).toBe('empty')
    expect(checkAnswer('x', '')).toBe('wrong')
  })
  it('suggests a rating', () => {
    expect(suggestedForAnswer('correct')).toBe('good')
    expect(suggestedForAnswer('close')).toBe('hard')
    expect(suggestedForAnswer('wrong')).toBe('again')
    expect(suggestedForAnswer('empty')).toBe('again')
  })
  it('edit distance', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3)
    expect(editDistance('', 'abc')).toBe(3)
  })
})
