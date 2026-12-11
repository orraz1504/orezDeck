/**
 * Hebrew / English bidi helpers for card text.
 *
 * Two problems with leaving it to the browser:
 *
 * 1. dir="auto" picks a paragraph's direction from its FIRST strong letter, so a Hebrew
 *    sentence that opens with an English term ("DNA הוא…") is laid out left-to-right and
 *    its words and punctuation come out scrambled. guessDir() looks at the whole text.
 *
 * 2. Arrow characters (→ ⇒ …) are not mirrored by the Unicode bidi algorithm. In a Hebrew
 *    run "א → ב → ג" is drawn with א on the right and every arrow pointing right, back at
 *    the previous step, and chains that mix English and Hebrew steps come out in a jumbled
 *    order. arrowEdits() gives each chain one direction and mirrors RTL arrows so they point
 *    along the reading order. Chains of English steps and arrows inside formulas keep →.
 */

export type Dir = 'rtl' | 'ltr'

/** Stands in for an LTR-isolated piece (a formula) when the text is analysed: neutral. */
export const ISOLATE = '￼'

const ARROW_PAIRS: [string, string][] = [
  ['→', '←'],
  ['⇒', '⇐'],
  ['⟶', '⟵'],
  ['⟹', '⟸'],
  ['↦', '↤'],
  ['⇌', '⇋'],
  ['⇀', '↼'],
  ['➡', '⬅'],
  ['⇨', '⇦'],
  ['↠', '↞'],
  ['⇢', '⇠'],
]
const MIRROR = new Map<string, string>(ARROW_PAIRS.flatMap(([a, b]) => [[a, b], [b, a]]))

/** Every arrow character that mirrorArrows() swaps (also used to keep "$A$ → $B$" in one LTR run). */
export const ARROW_CHARS = [...MIRROR.keys(), '↔', '⇔', '⟷', '⟺'].join('')

// Hebrew, Arabic, Syriac, Thaana, NKo… and their presentation forms.
const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-﻿]/
const LETTER = /\p{L}/u
const DIGIT = /\p{Nd}/u

function letterType(ch: string): 'R' | 'L' | 'D' | null {
  if (RTL_LETTER.test(ch)) return 'R'
  if (LETTER.test(ch)) return 'L'
  if (DIGIT.test(ch)) return 'D'
  return null
}

const RTL_WORD = /[֐-ࣿיִ-﷿ﹰ-﻿]+/g
const LTR_WORD = /[^\P{L}֐-ࣿיִ-﷿ﹰ-﻿]+/gu

/**
 * The direction a block of card text should be laid out in, or undefined when it has no
 * letters (numbers, formulas only), so it inherits the page's direction.
 * Hebrew wins unless English words clearly dominate: "DNA polymerase מוסיף נוקלאוטידים" is
 * a Hebrew sentence; "The term שלום means peace" is an English one.
 */
export function guessDir(text: string): Dir | undefined {
  const rtl = text.match(RTL_WORD)?.length ?? 0
  const ltr = text.match(LTR_WORD)?.length ?? 0
  if (!rtl && !ltr) return undefined
  return rtl * 2 >= ltr ? 'rtl' : 'ltr'
}

const RLM = '\u200F'
const LRM = '\u200E'

function isArrow(ch: string): boolean {
  return MIRROR.has(ch) || ch === '↔' || ch === '⇔' || ch === '⟷' || ch === '⟺'
}

/** Where a chain of arrows ends: ": ; ! ?", a line break, or ". ," followed by a space. */
function isDelimiter(text: string, i: number): boolean {
  const ch = text[i]
  if (':;!?\n'.includes(ch)) return true
  return (ch === '.' || ch === ',') && (i + 1 >= text.length || /\s/.test(text[i + 1]))
}

/** An edit to `text`, by position: put `text` before / after the char at pos, or replace it. */
export interface BidiEdit {
  pos: number
  side: 'before' | 'after' | 'replace'
  text: string
}

/**
 * How to lay out the arrows in `text`, in a paragraph of direction `base`.
 *
 * Arrows are grouped into chains ("א → ב → ג", up to ": ; , ." on either side), and each
 * chain gets ONE direction: RTL if its steps are Hebrew, LTR if they are English, the
 * paragraph's when they mix. The direction is pinned with invisible marks (RLM / LRM)
 * around every arrow and at both ends of the chain, so English steps inside a Hebrew
 * chain ("DNA → RNA → חלבון") still read in order, and RTL arrows are mirrored to point
 * along the reading order. Without this, the bidi algorithm places each arrow by its
 * neighbours and a mixed chain comes out scrambled.
 */
export function arrowEdits(text: string, base: Dir): BidiEdit[] {
  const arrows: number[] = []
  for (let i = 0; i < text.length; i++) if (isArrow(text[i])) arrows.push(i)
  if (!arrows.length) return []

  const chains: number[][] = [[arrows[0]]]
  for (let k = 1; k < arrows.length; k++) {
    let split = false
    for (let i = arrows[k - 1] + 1; i < arrows[k] && !split; i++) split = isDelimiter(text, i)
    if (split) chains.push([arrows[k]])
    else chains[chains.length - 1].push(arrows[k])
  }

  const edits: BidiEdit[] = []
  for (const chain of chains) {
    let start = chain[0]
    while (start > 0 && !isDelimiter(text, start - 1)) start--
    while (start < chain[0] && /\s/.test(text[start])) start++
    let end = chain[chain.length - 1] + 1
    while (end < text.length && !isDelimiter(text, end)) end++
    while (end > chain[chain.length - 1] + 1 && /\s/.test(text[end - 1])) end--

    let hasR = false
    let hasL = false
    for (let i = start; i < end; i++) {
      const t = letterType(text[i])
      if (t === 'R') hasR = true
      else if (t === 'L') hasL = true
    }
    const rtl = hasR === hasL ? base === 'rtl' : hasR
    const mark = rtl ? RLM : LRM
    edits.push({ pos: start, side: 'before', text: mark })
    for (const a of chain) {
      if (rtl && MIRROR.has(text[a])) edits.push({ pos: a, side: 'replace', text: MIRROR.get(text[a])! })
      edits.push({ pos: a, side: 'before', text: mark }, { pos: a, side: 'after', text: mark })
    }
    edits.push({ pos: end - 1, side: 'after', text: mark })
  }
  return edits
}

/** Applies edits (positions in the original string). */
export function applyEdits(text: string, edits: BidiEdit[]): string {
  if (!edits.length) return text
  const before: string[] = new Array(text.length).fill('')
  const after: string[] = new Array(text.length).fill('')
  const chars = text.split('')
  for (const e of edits) {
    if (e.side === 'replace') chars[e.pos] = e.text
    else if (e.side === 'before') before[e.pos] += e.text
    else after[e.pos] += e.text
  }
  return chars.map((c, i) => before[i] + c + after[i]).join('')
}


/** Arrow layout (see arrowEdits) for a plain string, in a paragraph of direction `base`. */
export function mirrorArrows(text: string, base: Dir): string {
  return applyEdits(text, arrowEdits(text, base))
}

/** Direction and display text for a short plain string (a title, a prompt, a hint). */
export function plainBidi(text: string, fallback: Dir = 'rtl'): { dir: Dir | undefined; text: string } {
  const dir = guessDir(text)
  return { dir, text: mirrorArrows(text, dir ?? fallback) }
}
