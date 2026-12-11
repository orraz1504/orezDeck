/**
 * Client-side image compression (no Firebase Storage on the Spark plan).
 * Images are stored as base64 WebP data URLs inside a Firestore document,
 * whose hard limit is 1 MiB.
 */

export const MAX_WIDTH = 1400
/** Very tall screenshots are scaled down too (firestore.rules allows up to 20000). */
export const MAX_HEIGHT = 8000
/** Aim for ~300 KB of image bytes. */
export const TARGET_BYTES = 300 * 1024
/** Hard ceiling for the data URL string (leaves room under the 1 MiB doc limit). */
export const MAX_DATA_URL = 900 * 1024

/** Only raster formats; SVG (can carry scripts) and HEIC are refused. */
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
export const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024
/** Decoded size cap (guards against "decompression bombs"). */
export const MAX_IMAGE_PIXELS = 50_000_000

/** Hebrew error message, or null when the file may be processed. */
export function checkImageFile(file: { type: string; size: number }): string | null {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) return 'אפשר להעלות רק PNG, JPEG, WebP או GIF.'
  if (file.size > MAX_IMAGE_FILE_BYTES) return `התמונה גדולה מ-20MB (${(file.size / 1024 / 1024).toFixed(1)}MB).`
  return null
}

const QUALITIES = [0.82, 0.72, 0.62, 0.52, 0.42, 0.32]

export interface CompressedImage {
  data: string
  width: number
  height: number
}

/** Bytes encoded by a base64 data URL. */
export function dataUrlBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  return Math.floor((b64.length * 3) / 4)
}

/** Target size for a given source size, never wider than MAX_WIDTH. */
export function fitWidth(w: number, h: number, maxW = MAX_WIDTH, maxH = MAX_HEIGHT): { width: number; height: number } {
  const scale = Math.min(1, maxW / w, maxH / h)
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

async function decode(blob: Blob): Promise<CanvasImageSource & { width: number; height: number }> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(blob)
    } catch {
      /* fall through (e.g. some HEIC/SVG cases) */
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return Object.assign(img, { width: img.naturalWidth, height: img.naturalHeight })
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Encodes `src` at width × height as WebP (JPEG where WebP can't be encoded), lowering quality
 * until it is ≈ `target` bytes. If the data URL is still longer than `maxLength`, shrinks the
 * dimensions and tries again; null when even that fails.
 */
function encode(src: CanvasImageSource, w: number, h: number, target: number, maxLength: number): CompressedImage | null {
  let width = w
  let height = h
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  for (let attempt = 0; attempt < 4; attempt++) {
    canvas.width = width
    canvas.height = height
    ctx.fillStyle = '#fff' // transparent PNGs → white, so masks/labels stay readable
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(src, 0, 0, width, height)

    let best = ''
    for (const q of QUALITIES) {
      let data = canvas.toDataURL('image/webp', q)
      if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', q)
      best = data
      if (dataUrlBytes(data) <= target) break
    }
    if (best.length <= maxLength) return { data: best, width, height }
    width = Math.round(width * 0.8)
    height = Math.round(height * 0.8)
  }
  return null
}

async function decodeChecked(blob: Blob) {
  const problem = checkImageFile(blob)
  if (problem) throw new Error(problem)
  const src = await decode(blob)
  if (src.width * src.height > MAX_IMAGE_PIXELS) throw new Error('התמונה גדולה מדי (יותר מ-50 מגה-פיקסל).')
  return src
}

/**
 * Resize to ≤ 1400 px wide and encode as WebP, lowering quality until the
 * image is ≈300 KB. If the data URL is still over ~900 KB, shrink the
 * dimensions and try again. Falls back to JPEG on browsers that can't encode WebP.
 */
export async function compressImage(blob: Blob): Promise<CompressedImage> {
  return (await compressImageSet(blob)).image
}

/* ── The sharper copy for zooming ── */

/** Width of the zoom copy. */
export const HIRES_WIDTH = 2400
export const HIRES_MAX_HEIGHT = 14000
/** Aim for ~900 KB of image bytes. */
export const HIRES_TARGET_BYTES = 900 * 1024
/** Characters per chunk document (well under Firestore's 1 MiB per document; firestore.rules allows 800 000). */
export const CHUNK_CHARS = 700_000
/** firestore.rules allows chunk ids 0–3. */
export const MAX_HIRES_CHUNKS = 4
/** Not worth a second copy unless it is at least this much wider than the study copy. */
const HIRES_MIN_GAIN = 1.25

export interface CompressedSet {
  image: CompressedImage
  /** Null when the source isn't much larger than the study copy. */
  hires: CompressedImage | null
}

/** The study copy (≤ 1400 px) and, for large sources, a zoom copy (≤ 2400 px), from one decode. */
export async function compressImageSet(blob: Blob): Promise<CompressedSet> {
  const src = await decodeChecked(blob)
  const small = fitWidth(src.width, src.height)
  const image = encode(src, small.width, small.height, TARGET_BYTES, MAX_DATA_URL)
  if (!image) throw new Error('התמונה גדולה מדי גם אחרי דחיסה')
  const big = fitWidth(src.width, src.height, HIRES_WIDTH, HIRES_MAX_HEIGHT)
  let hires: CompressedImage | null = null
  if (big.width >= image.width * HIRES_MIN_GAIN) {
    try {
      hires = encode(src, big.width, big.height, HIRES_TARGET_BYTES, CHUNK_CHARS * MAX_HIRES_CHUNKS)
    } catch {
      hires = null // the zoom copy is optional
    }
    if (hires && hires.width < image.width * HIRES_MIN_GAIN) hires = null
  }
  return { image, hires }
}

/** Splits a data URL into chunk-document strings (at most MAX_HIRES_CHUNKS, or null). */
export function splitChunks(data: string, size = CHUNK_CHARS): string[] | null {
  const parts: string[] = []
  for (let i = 0; i < data.length; i += size) parts.push(data.slice(i, i + size))
  return parts.length && parts.length <= MAX_HIRES_CHUNKS ? parts : null
}

/** Joins chunks back into the data URL; null when one is missing or the result isn't an image data URL. */
export function joinChunks(parts: (string | undefined)[], count: number): string | null {
  if (parts.length < count || parts.slice(0, count).some((p) => typeof p !== 'string')) return null
  const data = parts.slice(0, count).join('')
  return /^data:image\/(webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(data) ? data : null
}

/** data:…;base64 URL → Blob (without fetch(), which the CSP's connect-src would block). */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  const type = dataUrl.slice(5, dataUrl.indexOf(';')) || 'application/octet-stream'
  const bin = atob(dataUrl.slice(comma + 1))
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type })
}
