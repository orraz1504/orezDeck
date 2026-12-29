/**
 * Cards as static HTML, for the exports that leave the app (a web page, an Anki package).
 * Uses the app's own RichText, so lists, tables, text direction and arrows come out the same.
 * Only content is exported: no mastery, history or exam dates.
 */
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MathHtml, RichText } from '../../components/RichText'
import { plainBidi } from '../bidi'
import { clozeIndices, unwrapCloze } from '../cloze'
import { DEFAULT_PROMPT, targetLabel, targetMasks } from '../occlusion'
import type { Card, Mask } from '../types'

export interface ExportImage {
  /** data URL (WebP / JPEG) */
  data: string
  width: number
  height: number
}
export type ExportImages = ReadonlyMap<string, ExportImage>

/** One question and its answer, as HTML. For kind 'cloze' the front keeps its {{c1::…}} markers. */
export interface Face {
  /** Stable across exports (Anki updates a note it already has instead of adding it again). */
  id: string
  kind: 'basic' | 'cloze' | 'image'
  front: string
  back: string
  tags: string[]
  /** kind 'cloze': the cloze numbers that are cards. */
  clozes?: number[]
}

export interface FaceOptions {
  images: ExportImages
  /** Formula → HTML (already escaped). */
  math: (tex: string, display: boolean) => string
  /** The element that shows an image; it fills the width of its box. */
  picture: (imageId: string) => ReactNode
  /** One face per cloze text, with its markers (Anki), instead of one per hidden part. */
  clozeSource?: boolean
}

/** Cards of one cloze text or one image, in the order they first appear. */
export function groupByNote(cards: Card[]): Card[][] {
  const groups = new Map<string, Card[]>()
  for (const c of cards) {
    const key = c.noteId && (c.type === 'cloze' || c.type === 'image') ? `${c.type}:${c.noteId}` : c.id
    const list = groups.get(key)
    if (list) list.push(c)
    else groups.set(key, [c])
  }
  return [...groups.values()]
}

/** A cloze text where only the exported cards' numbers are still hidden. */
export function clozeTextOf(group: Card[]): { text: string; clozes: number[] } {
  let text = group[0].text ?? ''
  const wanted = new Set(group.map((c) => c.clozeIndex ?? 1))
  for (const i of clozeIndices(text)) if (!wanted.has(i)) text = unwrapCloze(text, i)
  return { text, clozes: clozeIndices(text) }
}

function Line({ text, className }: { text: string; className: string }) {
  const b = plainBidi(text)
  return (
    <div className={className} dir={b.dir ?? 'auto'}>
      {b.text}
    </div>
  )
}

const pct = (n: number) => `${+(n * 100).toFixed(3)}%`

/** An image, with boxes over it. Sized by its aspect, so the boxes always sit where they should. */
function Picture({ id, o, children }: { id: string; o: FaceOptions; children?: ReactNode }) {
  const { width, height } = o.images.get(id)!
  return (
    <div className="occ" style={{ maxWidth: `min(100%, ${width}px, ${+((85 * width) / height).toFixed(2)}vh)` }}>
      {o.picture(id)}
      {children}
    </div>
  )
}

function Box({ m, kind, children }: { m: Mask; kind: string; children?: ReactNode }) {
  return (
    <div className={`box ${kind}`} style={{ left: pct(m.x), top: pct(m.y), width: pct(m.w), height: pct(m.h) }}>
      {children}
    </div>
  )
}

function ImageSide({ card, o, revealed }: { card: Card; o: FaceOptions; revealed: boolean }) {
  const masks = card.masks ?? []
  const targets = targetMasks(masks, card.maskId)
  const label = targetLabel(targets)
  const locate = card.direction === 'locate'
  const notes = [...new Set(targets.map((m) => m.note?.trim()).filter((x): x is string => !!x))]
  return (
    <>
      {!revealed && <Line className="prompt" text={locate && label ? `איפה ${label}?` : card.prompt || DEFAULT_PROMPT} />}
      <Picture id={card.imageId!} o={o}>
        {masks.map((m) => {
          if (targets.includes(m)) {
            if (revealed) return <Box key={m.id} m={m} kind="box-open" />
            return locate ? <Box key={m.id} m={m} kind="box-other" /> : <Box key={m.id} m={m} kind="box-target">{m.hint || '?'}</Box>
          }
          return m.cover || locate || (card.occlusionMode ?? 'hideOne') === 'hideAll' ? <Box key={m.id} m={m} kind="box-other" /> : null
        })}
      </Picture>
      {revealed && label && <Line className="label" text={label} />}
      {revealed && notes.map((n, i) => <RichText key={i} text={n} />)}
      {revealed && card.extra?.trim() && <RichText text={card.extra} />}
    </>
  )
}

export function renderFaces(cards: Card[], o: FaceOptions): { faces: Face[]; skipped: number } {
  // React puts a preload <link> before images; it means nothing in a card.
  const html = (node: ReactNode) => renderToStaticMarkup(<MathHtml value={o.math}>{node}</MathHtml>).replace(/<link rel="preload"[^>]*>/g, '')
  const faces: Face[] = []
  let skipped = 0
  const answerImage = (c: Card) => c.imageId && o.images.has(c.imageId) && <Picture id={c.imageId} o={o} />

  for (const group of groupByNote(cards)) {
    const first = group[0]
    if (first.type === 'cloze' && o.clozeSource) {
      const { text, clozes } = clozeTextOf(group)
      if (!clozes.length) {
        skipped += group.length
        continue
      }
      faces.push({
        id: first.noteId ?? first.id,
        kind: 'cloze',
        front: html(<RichText text={text} cloze={{ revealed: true, source: true }} />),
        back: html(
          <>
            <RichText text={first.back} />
            {answerImage(first)}
          </>,
        ),
        tags: first.tags,
        clozes,
      })
      continue
    }
    for (const c of group) {
      const add = (front: ReactNode, back: ReactNode, id = c.id) =>
        faces.push({ id, kind: c.type === 'image' ? 'image' : 'basic', front: html(front), back: html(back), tags: c.tags })
      if (c.type === 'image') {
        if (!c.imageId || !o.images.has(c.imageId) || !targetMasks(c.masks, c.maskId).length) skipped++
        else add(<ImageSide card={c} o={o} revealed={false} />, <ImageSide card={c} o={o} revealed />)
      } else if (c.type === 'problem') {
        if (!c.variants?.length) skipped++
        c.variants?.forEach((v, i) =>
          add(
            <>
              {(c.front || c.group) && <Line className="prompt" text={(c.front || c.group)!} />}
              <RichText text={v.front} />
            </>,
            v.steps.map((s, j) => (
              <div key={j} className="step">
                <Line className="step-title" text={`${j + 1}. ${s.title}`} />
                <RichText text={s.body} />
              </div>
            )),
            `${c.id}-${i}`,
          ),
        )
      } else if (c.type === 'cloze') {
        const active = c.clozeIndex ?? 1
        add(
          <RichText text={c.text} cloze={{ active, revealed: false }} />,
          <>
            <RichText text={c.text} cloze={{ active, revealed: true }} />
            <RichText text={c.back} />
            {answerImage(c)}
          </>,
        )
      } else {
        add(
          <RichText text={c.front} />,
          <>
            <RichText text={c.back} />
            {answerImage(c)}
          </>,
        )
      }
    }
  }
  return { faces, skipped }
}

/** Card styles shared by the web page and the Anki note types. */
export const FACE_CSS = `
.rich p{margin:.4em 0}
.rich ul,.rich ol{text-align:start;margin:.4em 0;padding-inline-start:1.5em}
.rich table{border-collapse:collapse;margin:.6em auto}
.rich td{border:1px solid #9996;padding:4px 10px}
.rich code{font-family:monospace;background:#8882;border-radius:4px;padding:0 4px}
.math,.math-run{unicode-bidi:isolate}
.math-block{display:block;margin:.3em 0;padding:.3em 0;overflow-x:auto;text-align:center}
.cloze{color:#6b4fb3;font-weight:600}
.prompt{opacity:.75;margin-bottom:.5em}
.label{font-weight:700;margin:.5em 0}
.step{margin:.7em 0;text-align:start}
.step-title{font-weight:700}
.occ{position:relative;width:100%;margin:.5em auto;direction:ltr}
.occ img{display:block;width:100%!important;max-width:none!important;height:auto!important;max-height:none!important;margin:0!important}
.box{position:absolute;box-sizing:border-box;border-radius:4px;display:flex;align-items:center;justify-content:center;overflow:hidden;font-size:14px;line-height:1;font-weight:700;white-space:nowrap}
.box-target{background:#dd4a1a;color:#fff;border:2px solid #fff;box-shadow:0 0 0 2px #dd4a1a;z-index:1}
.box-other{background:#d3d6da;border:1px solid #b4b9bf}
.box-open{border:2.5px solid #c07a1e}
`.trim()
