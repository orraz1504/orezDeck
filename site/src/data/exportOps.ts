/** Exports cards out of the app: a web page for friends, text for Claude, a package for Anki. */
import reviewPrompt from '../../docs/claude-review-prompt.md?raw'
import { dataUrlBytesArray, extensionOf, safeFileName } from '../lib/export/files'
import type { ExportImage } from '../lib/export/faces'
import type { Card, Deck } from '../lib/types'
import { fetchImage } from './store'

export type ExportFormat = 'page' | 'claude' | 'anki'

export interface ExportResult {
  file: File
  /** Cards in the file (cards of an image that couldn't be loaded are left out). */
  count: number
  skipped: number
  /** Images that couldn't be loaded (offline, or deleted). */
  missingImages: number
  /** The Claude review as text, to copy. */
  text?: string
}

export async function exportCards(
  format: ExportFormat,
  deck: Pick<Deck, 'id' | 'name'>,
  cards: Card[],
  onProgress?: (msg: string) => void,
): Promise<ExportResult> {
  const ids = [...new Set(cards.map((c) => c.imageId).filter((x): x is string => !!x))]
  const images = new Map<string, ExportImage>()
  for (const [i, id] of ids.entries()) {
    onProgress?.(`טוען תמונה ${i + 1} מתוך ${ids.length}…`)
    const img = await fetchImage(id)
    if (img) images.set(id, img)
  }
  onProgress?.('מכין את הקובץ…')
  const missingImages = ids.length - images.size
  const name = safeFileName(deck.name)

  if (format === 'page') {
    const { buildPage } = await import('../lib/export/page')
    const { html, count, skipped } = await buildPage(deck.name, cards, images)
    return { file: new File([html], `${name}.html`, { type: 'text/html' }), count, skipped, missingImages }
  }

  if (format === 'anki') {
    const [{ buildApkg }, { default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
      import('../lib/export/anki'),
      import('sql.js'),
      import('sql.js/dist/sql-wasm-browser.wasm?url'),
    ])
    const SQL = await initSqlJs({ locateFile: () => wasmUrl })
    const { bytes, count, skipped } = await buildApkg(SQL, deck, cards, images)
    return { file: new File([bytes as BlobPart], `${name}.apkg`, { type: 'application/octet-stream' }), count, skipped, missingImages }
  }

  const { buildClaudeText } = await import('../lib/export/claude')
  const fileNames = new Map([...images].map(([id, im], i) => [id, `image-${i + 1}.${extensionOf(im.data)}`]))
  const text = buildClaudeText(reviewPrompt, deck.name, cards, (id) => fileNames.get(id))
  const base = { count: cards.length, skipped: 0, missingImages, text }
  if (!images.size) return { file: new File([text], `${name}.md`, { type: 'text/markdown' }), ...base }
  const { zipSync, strToU8 } = await import('fflate')
  const zip = zipSync({
    'cards.md': strToU8(text),
    ...Object.fromEntries([...images].map(([id, im]) => [fileNames.get(id)!, [dataUrlBytesArray(im.data), { level: 0 }] as [Uint8Array, { level: 0 }]])),
  })
  return { file: new File([zip as BlobPart], `${name}.zip`, { type: 'application/zip' }), ...base }
}
