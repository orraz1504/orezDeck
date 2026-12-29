/**
 * Light Markdown + KaTeX renderer for card content.
 *
 * Supports: paragraphs, line breaks, - / 1. lists, | tables |, **bold**,
 * *italic*, `code`, $inline$ and $$display$$ math, and cloze deletions.
 * Formulas are wrapped in an LTR-isolated span so they never get reordered by
 * the surrounding RTL text. Each text block gets its direction from guessDir()
 * (not dir="auto", which goes by the first letter only), and arrows are mirrored
 * where they run right-to-left (see lib/bidi).
 */
import { createContext, Fragment, memo, useContext, type ReactNode } from 'react'
import { applyEdits, ARROW_CHARS, arrowEdits, guessDir, ISOLATE, plainBidi, type BidiEdit, type Dir } from '../lib/bidi'
import { replaceClozes } from '../lib/cloze'
// KaTeX loads lazily (with mhchem for \ce{H2O}, \pu{12 mL}); see katexLoader.
import { getKatex, useKatexReady } from '../lib/katexLoader'

export interface ClozeOptions {
  /** The cN this card asks about. Undefined = show every cloze as plain text. */
  active?: number
  /** Question side hides the active cloze; answer side highlights it. */
  revealed: boolean
  /** Keep the {{c1::…}} markers around the rendered content (Anki export). */
  source?: boolean
}

/** Replaces how formulas become HTML (exports: MathML or MathJax source instead of KaTeX's HTML). */
export const MathHtml = createContext<((tex: string, display: boolean) => string) | null>(null)

interface Props {
  text: string | undefined | null
  cloze?: ClozeOptions
  /** Render as a single inline run (lists, previews). */
  inline?: boolean
  className?: string
}

/** Longer card text is cut before rendering (keeps a bad import from freezing the UI). */
const MAX_RENDER_CHARS = 50_000
/** Formulas longer than this are shown as plain text instead of being typeset. */
const MAX_TEX_CHARS = 5_000

const katexCache = new Map<string, string>()
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}
function renderTex(tex: string, display: boolean): string {
  const katex = getKatex()
  // Not loaded yet (first moments after start): show the source; nothing is cached.
  if (!katex) return `<span class="math-pending">${escapeHtml(tex)}</span>`
  const key = (display ? 'D' : 'I') + tex
  let html = katexCache.get(key)
  if (html === undefined) {
    // trust:false keeps \href, \url, \includegraphics and \htmlClass disabled; KaTeX escapes everything else.
    // maxSize / maxExpand stop layout bombs like \rule{99999em}{1em} or recursive macros.
    html =
      tex.length > MAX_TEX_CHARS
        ? `<code>${escapeHtml(tex.slice(0, 200))}…</code>`
        : katex.renderToString(tex, {
            displayMode: display,
            throwOnError: false,
            output: 'html',
            strict: false,
            trust: false,
            maxSize: 20,
            maxExpand: 500,
          })
    katexCache.set(key, html)
  }
  return html
}

/* Placeholders survive the Markdown pass untouched. */
const P_DISPLAY = '\u0001'
const P_INLINE = '\u0002'
const P_CLOZE = '\u0003'
const P_DOLLAR = '\u0004'
const P_RUN = '\u0005'

interface Ctx {
  display: string[]
  inline: string[]
  clozes: { index: number; content: string; hint?: string; state: 'plain' | 'hidden' | 'revealed' | 'source' }[]
  /** Groups of neighbouring math pieces, shown together left-to-right. */
  runs: string[]
  inlineOnly: boolean
}

function extractMath(s: string, ctx: Ctx): string {
  return s
    .replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => {
      ctx.display.push(tex.trim())
      return `${P_DISPLAY}${ctx.display.length - 1}${P_DISPLAY}`
    })
    .replace(/\$([^$\n]+?)\$/g, (_m, tex: string) => {
      ctx.inline.push(tex.trim())
      return `${P_INLINE}${ctx.inline.length - 1}${P_INLINE}`
    })
}

function extract(text: string, cloze: ClozeOptions | undefined, ctx: Ctx): string {
  const s = (text.length > MAX_RENDER_CHARS ? text.slice(0, MAX_RENDER_CHARS) + ' …' : text)
    .replace(/\r\n?/g, '\n')
    .replace(/\\\$/g, P_DOLLAR)
  const withClozes = replaceClozes(s, ({ index: idx, content, hint }) => {
    const state = cloze?.source ? 'source' : cloze?.active === undefined || idx !== cloze.active ? 'plain' : cloze.revealed ? 'revealed' : 'hidden'
    ctx.clozes.push({ index: idx, content: extractMath(content, ctx), hint, state })
    return `${P_CLOZE}${ctx.clozes.length - 1}${P_CLOZE}`
  })
  return extractMath(withClozes, ctx)
}

const INLINE_TOKEN = new RegExp(
  [
    `${P_INLINE}\\d+${P_INLINE}`,
    `${P_DISPLAY}\\d+${P_DISPLAY}`,
    `${P_CLOZE}\\d+${P_CLOZE}`,
    `${P_RUN}\\d+${P_RUN}`,
    P_DOLLAR,
    '\\*\\*[^*\\n]+?\\*\\*',
    '\\*[^*\\s][^*\\n]*?\\*',
    '`[^`\\n]+?`',
  ].join('|'),
  'g',
)

function Math({ tex, display }: { tex: string; display: boolean }) {
  const toHtml = useContext(MathHtml) ?? renderTex
  return (
    <span
      dir="ltr"
      className={display ? 'math math-block' : 'math math-inline'}
      dangerouslySetInnerHTML={{ __html: toHtml(tex, display) }}
    />
  )
}

/**
 * One equation is often split into pieces, e.g. "$m = $ {{c1::$10^{-3}$}}". Each piece
 * is LTR-isolated on its own, so in a Hebrew line the pieces come out in reverse
 * order ("10⁻³ m ="). Math pieces (and clozes that hold only math) separated by
 * nothing but spaces or operators are grouped into one LTR run. Commas and words
 * still split them, so a list like "a = 1, b = 2" keeps the line's RTL order.
 */
const MATH_PIECE = `(?:${P_INLINE}\\d+${P_INLINE}|${P_CLOZE}\\d+${P_CLOZE})`
const MATH_RUN = new RegExp(`${MATH_PIECE}(?:[ \\t=+\\-−×·*/<>≤≥≈≠^${ARROW_CHARS}]*${MATH_PIECE})+`, 'g')
const MATH_ONLY = new RegExp(`^\\s*(?:${P_INLINE}\\d+${P_INLINE}\\s*)+$`)
const CLOZE_TOKEN = new RegExp(`${P_CLOZE}(\\d+)${P_CLOZE}`, 'g')

function groupMathRuns(s: string, ctx: Ctx): string {
  return s.replace(MATH_RUN, (run) => {
    const clozesAreMath = [...run.matchAll(CLOZE_TOKEN)].every((m) => MATH_ONLY.test(ctx.clozes[Number(m[1])].content))
    if (!clozesAreMath) return run
    ctx.runs.push(run)
    return `${P_RUN}${ctx.runs.length - 1}${P_RUN}`
  })
}

function inline(text: string, ctx: Ctx, keyBase: string, grouped = false): ReactNode[] {
  const s = grouped ? text : groupMathRuns(text, ctx)
  const out: ReactNode[] = []
  let last = 0
  let k = 0
  for (const m of s.matchAll(INLINE_TOKEN)) {
    if (m.index > last) out.push(s.slice(last, m.index))
    const tok = m[0]
    const key = `${keyBase}-${k++}`
    const ch = tok[0]
    if (ch === P_INLINE) {
      out.push(<Math key={key} tex={ctx.inline[Number(tok.slice(1, -1))]} display={false} />)
    } else if (ch === P_DISPLAY) {
      out.push(<Math key={key} tex={ctx.display[Number(tok.slice(1, -1))]} display={!ctx.inlineOnly} />)
    } else if (ch === P_CLOZE) {
      const c = ctx.clozes[Number(tok.slice(1, -1))]
      if (c.state === 'hidden') {
        const hint = c.hint ? plainBidi(c.hint) : undefined
        out.push(
          <span key={key} className="cloze cloze--blank" dir={hint?.dir ?? 'auto'}>
            {hint ? `[ ${hint.text} ]` : '[ … ]'}
          </span>,
        )
      } else if (c.state === 'source') {
        out.push(
          <Fragment key={key}>
            {`{{c${c.index}::`}
            {inline(c.content, ctx, key)}
            {c.hint ? `::${c.hint}}}` : '}}'}
          </Fragment>,
        )
      } else if (c.state === 'revealed') {
        out.push(
          <span key={key} className="cloze">
            {inline(c.content, ctx, key)}
          </span>,
        )
      } else {
        out.push(<Fragment key={key}>{inline(c.content, ctx, key)}</Fragment>)
      }
    } else if (ch === P_RUN) {
      out.push(
        <span key={key} dir="ltr" className="math-run">
          {inline(ctx.runs[Number(tok.slice(1, -1))], ctx, key, true)}
        </span>,
      )
    } else if (ch === P_DOLLAR) {
      out.push('$')
    } else if (tok.startsWith('**')) {
      out.push(<strong key={key}>{inline(tok.slice(2, -2), ctx, key)}</strong>)
    } else if (tok.startsWith('`')) {
      out.push(<code key={key}>{tok.slice(1, -1)}</code>)
    } else {
      out.push(<em key={key}>{inline(tok.slice(1, -1), ctx, key)}</em>)
    }
    last = m.index + tok.length
  }
  if (last < s.length) out.push(s.slice(last))
  return out
}

/* ─────────── Direction and arrows ─────────── */

const ANY_TOKEN = new RegExp(
  `${P_INLINE}\\d+${P_INLINE}|${P_DISPLAY}\\d+${P_DISPLAY}|${P_CLOZE}\\d+${P_CLOZE}|${P_RUN}\\d+${P_RUN}|${P_DOLLAR}`,
  'g',
)

/**
 * The line as plain text, for bidi analysis. Formulas become ISOLATE (neutral, like the
 * isolated spans they render as). A hidden cloze contributes its letters (so the question
 * and the answer side are laid out the same way) but no arrows or delimiters.
 * src maps each char back to where an edit for it goes: [start, end) in the line (owner -1)
 * or in a cloze's content (owner = cloze index); `edit` marks a plain char that can be replaced.
 */
interface Flat {
  text: string
  src: { owner: number; start: number; end: number; edit: boolean }[]
}

function flatten(s: string, ctx: Ctx, owner = -1, out: Flat = { text: '', src: [] }, hiddenAt?: Flat['src'][number]): Flat {
  let last = 0
  const plain = (to: number) => {
    for (let i = last; i < to; i++) {
      if (hiddenAt) {
        out.text += /[\p{L}\p{Nd}]/u.test(s[i]) ? s[i] : ISOLATE
        out.src.push(hiddenAt)
      } else {
        out.text += s[i]
        out.src.push({ owner, start: i, end: i + 1, edit: true })
      }
    }
  }
  for (const m of s.matchAll(ANY_TOKEN)) {
    plain(m.index)
    const tok = m[0]
    const at = hiddenAt ?? { owner, start: m.index, end: m.index + tok.length, edit: false }
    if (tok[0] === P_CLOZE) {
      const idx = Number(tok.slice(1, -1))
      flatten(ctx.clozes[idx].content, ctx, idx, out, ctx.clozes[idx].state === 'hidden' ? at : hiddenAt)
    } else {
      out.text += tok === P_DOLLAR ? '$' : ISOLATE
      out.src.push(at)
    }
    last = m.index + tok.length
  }
  plain(s.length)
  return out
}

/** Applies arrowEdits() made on the flat text to the line and the cloze contents it came from. */
function applyArrowEdits(line: string, flat: Flat, base: Dir, ctx: Ctx): string {
  const edits = arrowEdits(flat.text, base)
  if (!edits.length) return line
  const byOwner = new Map<number, BidiEdit[]>()
  for (const e of edits) {
    const src = flat.src[e.pos]
    if (e.side === 'replace' && !src.edit) continue
    const list = byOwner.get(src.owner) ?? []
    byOwner.set(src.owner, list)
    if (e.side === 'replace') list.push({ pos: src.start, side: 'replace', text: e.text })
    else if (e.side === 'before') list.push({ pos: src.start, side: 'before', text: e.text })
    else list.push({ pos: src.end - 1, side: 'after', text: e.text })
  }
  for (const [owner, list] of byOwner) if (owner !== -1) ctx.clozes[owner].content = applyEdits(ctx.clozes[owner].content, list)
  return applyEdits(line, byOwner.get(-1) ?? [])
}

/**
 * Groups math runs, picks the direction for a block of lines (a paragraph, a list item,
 * a table cell) and lays out its arrow chains (see arrowEdits). The returned lines
 * are already grouped: render them with inline(…, grouped = true).
 */
function prepareLines(lines: string[], ctx: Ctx): { lines: string[]; dir: Dir | undefined } {
  const grouped = lines.map((l) => groupMathRuns(l, ctx))
  // Group formulas inside clozes now too, so an arrow between two of them stays inside the LTR run.
  for (const l of grouped) {
    for (const m of l.matchAll(CLOZE_TOKEN)) {
      const c = ctx.clozes[Number(m[1])]
      c.content = groupMathRuns(c.content, ctx)
    }
  }
  const flats = grouped.map((l) => flatten(l, ctx))
  const dir = guessDir(flats.map((f) => f.text).join('\n'))
  return { lines: grouped.map((l, i) => applyArrowEdits(l, flats[i], dir ?? 'rtl', ctx)), dir }
}

/** A paragraph may contain display math; split it into text and math blocks. */
function paragraph(lines: string[], ctx: Ctx, key: string): ReactNode[] {
  const text = lines.join('\n')
  const parts = text.split(new RegExp(`(${P_DISPLAY}\\d+${P_DISPLAY})`))
  const out: ReactNode[] = []
  parts.forEach((part, i) => {
    const k = `${key}-${i}`
    if (part.startsWith(P_DISPLAY)) {
      out.push(<Math key={k} tex={ctx.display[Number(part.slice(1, -1))]} display />)
      return
    }
    const trimmed = part.replace(/^\n+|\n+$/g, '')
    if (!trimmed.trim()) return
    const { lines: prepared, dir } = prepareLines(trimmed.split('\n'), ctx)
    const withBreaks: ReactNode[] = []
    prepared.forEach((ln, j) => {
      if (j) withBreaks.push(<br key={`${k}-br${j}`} />)
      withBreaks.push(...inline(ln, ctx, `${k}-${j}`, true))
    })
    out.push(
      <p key={k} dir={dir}>
        {withBreaks}
      </p>,
    )
  })
  return out
}

function list(Tag: 'ul' | 'ol', items: string[], ctx: Ctx, key: string): ReactNode {
  const prepared = items.map((it) => prepareLines([it], ctx))
  // The list's own direction (which side the bullets are on) follows most of its items.
  const rtl = prepared.filter((p) => p.dir !== 'ltr').length
  return (
    <Tag key={key} dir={rtl * 2 >= prepared.length ? 'rtl' : 'ltr'}>
      {prepared.map((p, j) => (
        <li key={j} dir={p.dir}>
          {inline(p.lines[0], ctx, `${key}-${j}`, true)}
        </li>
      ))}
    </Tag>
  )
}

function blocks(s: string, ctx: Ctx): ReactNode[] {
  const lines = s.split('\n')
  const out: ReactNode[] = []
  let para: string[] = []
  let i = 0
  const flush = () => {
    if (para.length) out.push(...paragraph(para, ctx, `p${out.length}`))
    para = []
  }

  while (i < lines.length) {
    const line = lines[i]
    const t = line.trim()
    if (!t) {
      flush()
      i++
    } else if (/^[-*•]\s+/.test(t)) {
      flush()
      const items: string[] = []
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) items.push(lines[i++].trim().replace(/^[-*•]\s+/, ''))
      out.push(list('ul', items, ctx, `ul${out.length}`))
    } else if (/^\d+[.)]\s+/.test(t)) {
      flush()
      const items: string[] = []
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) items.push(lines[i++].trim().replace(/^\d+[.)]\s+/, ''))
      out.push(list('ol', items, ctx, `ol${out.length}`))
    } else if (t.startsWith('|')) {
      flush()
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const r = lines[i++].trim()
        if (/^\|[\s:|-]+\|?$/.test(r)) continue // separator row
        rows.push(
          r
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((c) => c.trim()),
        )
      }
      const key = `t${out.length}`
      out.push(
        <table key={key}>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => {
                  const cell = prepareLines([c], ctx)
                  return (
                    <td key={ci} dir={cell.dir}>
                      {inline(cell.lines[0], ctx, `${key}-${ri}-${ci}`, true)}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>,
      )
    } else {
      para.push(line)
      i++
    }
  }
  flush()
  return out
}

function RichTextImpl({ text, cloze, inline: inlineOnly = false, className }: Props) {
  useKatexReady()
  if (!text) return null
  const ctx: Ctx = { display: [], inline: [], clozes: [], runs: [], inlineOnly }
  const s = extract(text, cloze, ctx)

  if (inlineOnly) {
    const { lines, dir } = prepareLines([s.replace(/\s*\n\s*/g, ' ')], ctx)
    return (
      <span className={className} dir={dir ?? 'auto'}>
        {inline(lines[0], ctx, 'i', true)}
      </span>
    )
  }
  return <div className={`rich ${className ?? ''}`}>{blocks(s, ctx)}</div>
}

export const RichText = memo(RichTextImpl)
