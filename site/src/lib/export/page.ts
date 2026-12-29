/**
 * Cards as one self-contained web page, for friends without the app: opens in any browser,
 * offline, and tapping a question shows its answer. No scripts and no network (see the CSP),
 * formulas are MathML (drawn by the browser, no fonts to embed) and each image is stored once.
 */
import { createElement } from 'react'
import { getKatex, loadKatex } from '../katexLoader'
import type { Card } from '../types'
import { FACE_CSS, renderFaces, type ExportImages } from './faces'

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

const PAGE_CSS = `
:root{color-scheme:light dark;--bg:#f6f6f3;--card:#fff;--line:#e2e2dc;--dim:#6b6f74}
@media (prefers-color-scheme:dark){:root{--bg:#131517;--card:#1b1e21;--line:#2b2f34;--dim:#9a9fa5}.cloze{color:#b9a3f0!important}}
body{margin:0;background:var(--bg);font:17px/1.55 system-ui,-apple-system,"Segoe UI",Arial,sans-serif}
main{max-width:680px;margin:0 auto;padding:20px 14px 60px}
h1{font-size:1.5rem;margin:0}
.sub,.tags{color:var(--dim);font-size:.85rem}
.sub{margin:4px 0 18px}
details{background:var(--card);border:1px solid var(--line);border-radius:14px;margin:12px 0;break-inside:avoid}
summary{cursor:pointer;padding:14px 16px;list-style:none}
summary::-webkit-details-marker{display:none}
.answer{border-top:1px solid var(--line);padding:12px 16px}
.pic{width:100%;background-size:100% 100%}
`.trim()

export async function buildPage(deckName: string, cards: Card[], images: ExportImages): Promise<{ html: string; count: number; skipped: number }> {
  await loadKatex()
  const index = new Map([...images.keys()].map((id, i) => [id, i]))
  const { faces, skipped } = renderFaces(cards, {
    images,
    math: (tex, displayMode) =>
      getKatex()!.renderToString(tex, { displayMode, output: 'mathml', throwOnError: false, strict: false, trust: false, maxSize: 20, maxExpand: 500 }),
    // A CSS background, so an image shown on many cards is in the file once.
    picture: (id) => createElement('div', { className: `pic pic${index.get(id)}`, role: 'img' }),
  })
  const pictures = [...images].map(([id, im]) => `.pic${index.get(id)}{aspect-ratio:${im.width}/${im.height};background-image:url(${im.data})}`)
  const items = faces.map((f) => {
    const tags = f.tags.length ? `<div class="tags" dir="auto">${escapeHtml(f.tags.join(' · '))}</div>` : ''
    return `<details><summary>${tags}${f.front}</summary><div class="answer">${f.back}</div></details>`
  })
  const name = escapeHtml(deckName)
  const html = `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}</title>
<style>
${FACE_CSS}
${PAGE_CSS}
${pictures.join('\n')}
</style>
</head>
<body>
<main>
<h1 dir="auto">${name}</h1>
<div class="sub">${faces.length} כרטיסים · הקישו על שאלה כדי לראות את התשובה</div>
${items.join('\n')}
</main>
</body>
</html>
`
  return { html, count: faces.length, skipped }
}
