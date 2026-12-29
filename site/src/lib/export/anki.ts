/**
 * Cards as an Anki package (.apkg): a ZIP with an SQLite collection (schema 11, which every
 * Anki version and AnkiDroid / AnkiMobile import), the images, and a "media" index.
 * Formulas become MathJax (\( \), \[ \]), which Anki renders by itself; cloze texts stay
 * real Anki clozes. All cards arrive as new.
 */
import { createElement } from 'react'
import type { SqlJsStatic } from 'sql.js'
import { dataUrlBytesArray, extensionOf } from './files'
import { FACE_CSS, renderFaces, type ExportImages, type Face } from './faces'
import type { Card } from '../types'

// Fixed ids: later exports reuse the same note types instead of adding new ones.
const BASIC_ID = 1767000000001
const CLOZE_ID = 1767000000002
const IMAGE_ID = 1767000000003
const TYPE_ID: Record<Face['kind'], number> = { basic: BASIC_ID, cloze: CLOZE_ID, image: IMAGE_ID }

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)

/** LaTeX for Anki. "}}" and "::" would end or split a cloze around the formula. */
export function ankiMath(tex: string, display: boolean): string {
  const t = escapeHtml(tex.replace(/\}(?=\})/g, '} ').replace(/:(?=:)/g, ':{}'))
  return display ? `\\[${t}\\]` : `\\(${t}\\)`
}

const SCHEMA = `
CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null);
CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null);
CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null);
CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null);
CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null);
CREATE INDEX ix_notes_usn on notes (usn);
CREATE INDEX ix_cards_usn on cards (usn);
CREATE INDEX ix_revlog_usn on revlog (usn);
CREATE INDEX ix_cards_nid on cards (nid);
CREATE INDEX ix_cards_sched on cards (did, queue, due);
CREATE INDEX ix_revlog_cid on revlog (cid);
CREATE INDEX ix_notes_csum on notes (csum);
`

const CARD_CSS = `.card{font-family:Arial,sans-serif;font-size:20px;line-height:1.5;text-align:center;direction:rtl}
.nightMode .cloze{color:#b9a3f0}
${FACE_CSS}`

function noteType(id: number, name: string, cloze: boolean, fields: string[], qfmt: string, afmt: string, mod: number) {
  return {
    id,
    name,
    type: cloze ? 1 : 0,
    mod,
    usn: -1,
    sortf: 0,
    did: null,
    tmpls: [{ name: cloze ? 'Cloze' : 'Card 1', ord: 0, qfmt, afmt, bqfmt: '', bafmt: '', did: null }],
    flds: fields.map((f, ord) => ({ name: f, ord, sticky: false, rtl: true, font: 'Arial', size: 20, media: [] })),
    css: CARD_CSS,
    latexPre: '\\documentclass[12pt]{article}\n\\special{papersize=3in,5in}\n\\usepackage{amssymb,amsmath}\n\\pagestyle{empty}\n\\setlength{\\parindent}{0in}\n\\begin{document}\n',
    latexPost: '\\end{document}',
    tags: [],
    vers: [],
    req: [[0, 'any', [0]]],
  }
}

const deckEntry = (id: number, name: string, mod: number) => ({
  id,
  name,
  mod,
  usn: -1,
  desc: '',
  dyn: 0,
  conf: 1,
  collapsed: false,
  browserCollapsed: false,
  extendNew: 0,
  extendRev: 0,
  newToday: [0, 0],
  revToday: [0, 0],
  lrnToday: [0, 0],
  timeToday: [0, 0],
})

/** Anki's default deck options (id 1). */
const DCONF = {
  1: {
    id: 1,
    name: 'Default',
    mod: 0,
    usn: 0,
    autoplay: true,
    replayq: true,
    timer: 0,
    maxTaken: 60,
    dyn: false,
    new: { bury: false, delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
    rev: { bury: false, ease4: 1.3, hardFactor: 1.2, ivlFct: 1, maxIvl: 36500, perDay: 200 },
    lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
  },
}

/** A stable positive number for a string (FNV-1a), for the deck id. */
function hash(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

function buildCollection(SQL: SqlJsStatic, deck: { id: string; name: string }, faces: Face[], now: number): Uint8Array {
  const sec = Math.floor(now / 1000)
  // "::" means a sub-deck in Anki.
  const name = deck.name.replace(/:{2,}/g, ':').trim() || 'Deck'
  const did = 1_600_000_000_000 + hash(deck.id)
  const models = {
    [BASIC_ID]: noteType(BASIC_ID, 'Orez Basic', false, ['Front', 'Back'], '{{Front}}', '{{FrontSide}}<hr id=answer>{{Back}}', sec),
    // The answer side has its own copy of the image, so it replaces the question.
    [IMAGE_ID]: noteType(IMAGE_ID, 'Orez Image', false, ['Front', 'Back'], '{{Front}}', '{{Back}}', sec),
    [CLOZE_ID]: noteType(CLOZE_ID, 'Orez Cloze', true, ['Text', 'Back Extra'], '{{cloze:Text}}', '{{cloze:Text}}{{#Back Extra}}<hr>{{Back Extra}}{{/Back Extra}}', sec),
  }
  const conf = { activeDecks: [1], curDeck: 1, newSpread: 0, collapseTime: 1200, timeLim: 0, estTimes: true, dueCounts: true, curModel: null, nextPos: 1, sortType: 'noteFld', sortBackwards: false, addToCur: true }
  const db = new SQL.Database()
  try {
    db.run(SCHEMA)
    db.run('INSERT INTO col VALUES (1,?,?,?,11,0,0,0,?,?,?,?,?)', [
      sec,
      now,
      now,
      JSON.stringify(conf),
      JSON.stringify(models),
      JSON.stringify({ 1: deckEntry(1, 'Default', sec), [did]: deckEntry(did, name, sec) }),
      JSON.stringify(DCONF),
      '{}',
    ])
    db.run('BEGIN')
    let cardId = now
    faces.forEach((f, i) => {
      const noteId = now + i
      const tags = f.tags.map((t) => t.trim().replace(/\s+/g, '_')).filter(Boolean)
      const sortText = f.front.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
      db.run('INSERT INTO notes VALUES (?,?,?,?,-1,?,?,?,0,0,?)', [
        noteId,
        `orez-${f.id}`,
        TYPE_ID[f.kind],
        sec,
        tags.length ? ` ${tags.join(' ')} ` : '',
        `${f.front}\x1f${f.back}`,
        sortText,
        '',
      ])
      for (const ord of f.kind === 'cloze' ? f.clozes!.map((n) => n - 1) : [0]) {
        db.run('INSERT INTO cards VALUES (?,?,?,?,?,-1,0,0,?,0,0,0,0,0,0,0,0,?)', [cardId++, noteId, did, ord, sec, i + 1, ''])
      }
    })
    db.run('COMMIT')
    return db.export()
  } finally {
    db.close()
  }
}

export async function buildApkg(
  SQL: SqlJsStatic,
  deck: { id: string; name: string },
  cards: Card[],
  images: ExportImages,
  now = Date.now(),
): Promise<{ bytes: Uint8Array; count: number; skipped: number }> {
  const { zipSync, strToU8 } = await import('fflate')
  const fileOf = (id: string) => `orez-${id}.${extensionOf(images.get(id)!.data)}`
  const { faces, skipped } = renderFaces(cards, {
    images,
    math: ankiMath,
    picture: (id) => createElement('img', { src: fileOf(id) }),
    clozeSource: true,
  })
  const ids = [...images.keys()]
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    'collection.anki2': buildCollection(SQL, deck, faces, now),
    media: strToU8(JSON.stringify(Object.fromEntries(ids.map((id, i) => [i, fileOf(id)])))),
  }
  // Images are compressed already.
  ids.forEach((id, i) => (files[i] = [dataUrlBytesArray(images.get(id)!.data), { level: 0 }]))
  return { bytes: zipSync(files), count: faces.reduce((sum, f) => sum + (f.clozes?.length ?? 1), 0), skipped }
}
