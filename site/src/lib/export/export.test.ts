import { strFromU8, unzipSync } from 'fflate'
import initSqlJs from 'sql.js'
import { describe, expect, it } from 'vitest'
import { parseJsonImport } from '../importer'
import type { Card, Mask } from '../types'
import { ankiMath, buildApkg } from './anki'
import { buildClaudeText } from './claude'
import type { ExportImages } from './faces'
import { safeFileName } from './files'
import { buildPage } from './page'

const base = { createdAt: 1, mastery: 3, lastSeen: 5, lapses: 2, seenInRound: 1, lastRating: null, tags: ['לב וכלי דם'] }
const masks: Mask[] = [
  { id: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.1, label: 'Aorta', hint: 'כלי דם', note: 'יוצא מהחדר ה**שמאלי**' },
  { id: 'b', x: 0.5, y: 0.5, w: 0.2, h: 0.1, label: 'Left ventricle' },
  { id: 'c', x: 0.8, y: 0.8, w: 0.1, h: 0.1, label: 'credit', cover: true },
]
const cloze = 'מילי: $m = $ {{c1::$\\frac{1}{10^{3} }$::חזקה}}, ו-{{c2::מיקרו}} ו-{{c3::ננו}}'
const image = { ...base, type: 'image' as const, noteId: 'n2', imageId: 'img1', masks, occlusionMode: 'hideAll' as const }
const cards: Card[] = [
  { ...base, id: 'b1', type: 'basic', front: 'האם $a < b$ & <script>x</script>?', back: '**כן**\n- אחד\n- שניים\n\n$$\\frac{a}{b^{2}}$$\n$\\ce{H2O}$', imageId: 'img2' },
  { ...base, id: 'z1', type: 'cloze', noteId: 'n1', text: cloze, clozeIndex: 1, back: 'הערה' },
  { ...base, id: 'z2', type: 'cloze', noteId: 'n1', text: cloze, clozeIndex: 2, back: 'הערה' },
  { ...image, id: 'i1', maskId: 'a' },
  { ...image, id: 'i2', maskId: 'b' },
  { ...image, id: 'i3', maskId: 'b', direction: 'locate' },
  { ...base, id: 'p1', type: 'problem', front: 'מבחן t', variants: [{ front: 'n = 5', steps: [{ title: 'השערות', body: '$H_0$' }] }, { front: 'n = 9', steps: [{ title: '', body: 'x' }] }] },
  { ...base, id: 'x1', type: 'image', imageId: 'gone', masks, maskId: 'a' },
]
const pixel = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='
const images: ExportImages = new Map([
  ['img1', { data: pixel, width: 800, height: 600 }],
  ['img2', { data: pixel.replace('webp', 'jpeg'), width: 10, height: 10 }],
])

describe('Anki package', async () => {
  const SQL = await initSqlJs()
  const { bytes, count, skipped } = await buildApkg(SQL, { id: 'd1', name: 'ביולוגיה::א' }, cards, images, 1_790_000_000_000)
  const zip = unzipSync(bytes)
  const db = new SQL.Database(zip['collection.anki2'])
  const rows = (sql: string) => db.exec(sql)[0].values

  it('writes one note per cloze text and per problem variant, and skips cards without their image', () => {
    expect(count).toBe(8)
    expect(skipped).toBe(1)
    expect(rows('select count(*) from notes')[0][0]).toBe(7)
    expect(rows('select ord from cards c join notes n on n.id = c.nid where n.guid = "orez-n1" order by ord').flat()).toEqual([0, 1])
  })

  it('keeps clozes and hints as Anki clozes, and unwraps the ones that are not exported', () => {
    const flds = rows('select flds from notes where guid = "orez-n1"')[0][0] as string
    expect(flds).toContain('{{c1::')
    expect(flds).toContain('::חזקה}}')
    expect(flds).toContain('{{c2::מיקרו}}')
    expect(flds).not.toContain('{{c3')
    expect(flds).toContain('ננו')
  })

  it('escapes HTML and writes formulas for MathJax', () => {
    const flds = rows('select flds from notes where guid = "orez-b1"')[0][0] as string
    expect(flds).toContain('\\(a &lt; b\\)')
    expect(flds).toContain('&lt;script&gt;')
    expect(flds).toContain('\\(\\ce{H2O}\\)')
    expect(flds).toContain('<li')
  })

  it('never puts }} or :: of a formula inside a cloze', () => {
    expect(ankiMath('\\frac{a}{b^{c^{2}}}', false)).toBe('\\(\\frac{a}{b^{c^{2} } }\\)')
    expect(ankiMath('a::b', true)).not.toContain('::')
  })

  it('packs the images the notes use', () => {
    expect(JSON.parse(strFromU8(zip.media))).toEqual({ 0: 'orez-img1.webp', 1: 'orez-img2.jpg' })
    expect(zip['0'].length).toBeGreaterThan(10)
    expect(rows('select flds from notes where guid = "orez-i1"')[0][0]).toContain('src="orez-img1.webp"')
  })

  it('writes tags without spaces and no progress', () => {
    expect(rows('select distinct tags from notes')).toEqual([[' לב_וכלי_דם ']])
    expect(rows('select distinct type, queue, reps, lapses, ivl from cards')).toEqual([[0, 0, 0, 0, 0]])
  })

  it("doesn't show the answer on the question side of an image", () => {
    const [q, a] = (rows('select flds from notes where guid = "orez-i1"')[0][0] as string).split('\x1f')
    expect(q).not.toContain('Aorta')
    expect(q).toContain('כלי דם')
    expect(a).toContain('Aorta')
    expect(q + a).not.toContain('<link')
  })
})

describe('web page', () => {
  it('is self-contained, escaped, and stores each image once', async () => {
    const { html, count, skipped } = await buildPage('<b>לב</b>', cards, images)
    expect([count, skipped]).toEqual([8, 1])
    expect(html).toContain('<title>&lt;b&gt;לב&lt;/b&gt;</title>')
    expect(html).not.toMatch(/<script/i)
    expect(html).toContain('<math')
    expect(html.split(pixel).length - 1).toBe(1)
    expect(html.match(/<details>/g)).toHaveLength(8)
  })
})

describe('text for Claude', () => {
  it('is in the import format, so corrected cards can be imported back', () => {
    const text = buildClaudeText('פרומפט', 'ביולוגיה', cards.slice(0, 7), (id) => `${id}.webp`)
    const { deckName, rows, error } = parseJsonImport(text)
    expect(error).toBeUndefined()
    expect(deckName).toBe('ביולוגיה')
    expect(rows.map((r) => [r.type, r.status])).toEqual([
      ['basic', 'ok'],
      ['cloze', 'ok'],
      ['image', 'ok'],
      ['problem', 'ok'],
    ])
    expect(rows[0].cards[0].front).toBe(cards[0].front)
    expect(rows[1].cards).toHaveLength(2)
    expect(rows[2].image!.masks.map((m) => m.label)).toEqual(['Aorta', 'Left ventricle'])
    expect(text).not.toContain('mastery')
  })
})

it('safeFileName', () => {
  expect(safeFileName('אנטומיה: גפה/עליונה?')).toBe('אנטומיה גפה עליונה')
  expect(safeFileName('///')).toBe('cards')
})
