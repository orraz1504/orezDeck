/** Firestore data model. See firestore.rules and README for the collection layout. */

export type CardType = 'basic' | 'cloze' | 'image' | 'problem'
export type Rating = 'again' | 'hard' | 'good' | 'easy'
export type StudyMode = 'continue' | 'weak' | 'all'
export type SessionSize = 20 | 50 | 100 | 'all'
export type OcclusionMode = 'hideOne' | 'hideAll'
/** Answer side of an image card: the typed label, or the original image under the box. */
export type RevealStyle = 'label' | 'image'

/** Cached counters on the deck doc, so the home screen doesn't read every card. */
export interface DeckSummary {
  total: number
  seen: number
  high: number
}

/** users/{uid}/decks/{deckId} */
export interface Deck {
  id: string
  name: string
  /** ISO date, YYYY-MM-DD */
  examDate?: string | null
  /** Exam time "HH:MM" (local); missing = 09:00 (STUDY.examHour). */
  examTime?: string | null
  /** Free-text exam label, e.g. "מועד א'" */
  examLabel?: string | null
  createdAt: number
  /** Current round (סבב). Starts at 1. */
  roundNumber: number
  /** When the previous round was completed (ms epoch). */
  lastRoundEndedAt?: number | null
  stats?: DeckSummary
}

/** Where a mask's box came from: text detection, Claude's estimate, or drawn by hand. */
export type MaskSource = 'ocr' | 'claude' | 'manual'

/** Rectangle in relative image coordinates (0–1). */
export interface Mask {
  id: string
  x: number
  y: number
  w: number
  h: number
  /** The answer shown when this mask is revealed (for OCR boxes: the recognised text). */
  label: string
  /** Missing on masks saved before OCR existed. */
  source?: MaskSource
  /** Shown in the "?" box on the question side, e.g. "שריר". */
  hint?: string
  /** Markdown + KaTeX, shown on the answer side of this box's card. */
  note?: string
  /** Boxes with the same group are asked together, as one card. */
  group?: string
  /** Only hides text (irrelevant, or giving the answer away): always covered, never asked. */
  cover?: boolean
}

/** Limits shared with firestore.rules (validMasks / validMask) and the backup validator. */
export const MAX_MASKS = 100
export const MAX_LABEL = 200
export const MAX_HINT = 60
export const MAX_MASK_NOTE = 2000
export const MAX_GROUP = 40
export const MAX_EXTRA = 20000

/** "Name it" (default) or "where is it?" (tap the image). */
export type ImageDirection = 'name' | 'locate'

/**
 * users/{uid}/decks/{deckId}/notes/{noteId}: one occluded image and its boxes. Its cards keep
 * only what tells them apart (maskId = target key, direction) and their progress.
 * Older image cards have no note doc and carry these fields themselves (see withNote).
 */
export interface ImageNote {
  id: string
  type: 'image'
  imageId: string
  masks: Mask[]
  occlusionMode: OcclusionMode
  revealStyle: RevealStyle
  prompt: string
  /** Markdown + KaTeX shown on the answer side of every card of the image. */
  extra?: string
  /** Also make a "where is …?" card for every labelled target. */
  locate?: boolean
  /** Type the answer before revealing it. */
  typeAnswer?: boolean
  tags: string[]
  createdAt: number
}

export interface ProblemStep {
  title: string
  /** Markdown + KaTeX */
  body: string
}

export interface ProblemVariant {
  /** Markdown + KaTeX; may include a small table for the given values */
  front: string
  steps: ProblemStep[]
}

/** Learning progress — the fields the algorithm reads and writes. */
export interface CardProgress {
  mastery: number // 0–5
  lastSeen: number | null // ms epoch
  lapses: number
  /** Last round in which the card was seen; 0 = never. */
  seenInRound: number
  lastRating: Rating | null
  /** "שוב" answers since the card's content was last edited; missing = `lapses` (older cards). */
  lapsesSinceEdit?: number
  /** ms from showing the card to "הצג תשובה", last time. */
  lastAnswerMs?: number
}

/** users/{uid}/decks/{deckId}/cards/{cardId} */
export interface Card extends CardProgress {
  id: string
  type: CardType
  tags: string[]
  createdAt: number

  /**
   * Cards generated from one source (all clozes of one text, all masks of one
   * image) share a noteId so they can be edited together.
   */
  noteId?: string

  // basic
  front?: string
  back?: string

  // cloze — `text` is the full source; `clozeIndex` is the cN this card asks about.
  text?: string
  clozeIndex?: number
  // `back` doubles as the optional "note on the answer side" for cloze.

  // image — stored on the card: imageId, maskId, direction. The rest comes from the note doc
  // (merged in by the store) or, on cards saved before note docs existed, from the card itself.
  imageId?: string
  masks?: Mask[]
  /** The target this card asks about: a mask id, or "g:<group>" for a group of boxes (see lib/occlusion). */
  maskId?: string
  /** Index of that mask in `masks` (lets firestore.rules validate it). Only on older cards. */
  maskIndex?: number
  /** Missing = 'name'. */
  direction?: ImageDirection
  occlusionMode?: OcclusionMode
  revealStyle?: RevealStyle
  /** prompt shown above the image, e.g. "מה המבנה המסומן?" */
  prompt?: string
  /** From the note doc (never stored on a card). */
  extra?: string
  locate?: boolean
  typeAnswer?: boolean

  // problem
  group?: string
  variants?: ProblemVariant[]
  /** index of the variant last shown, so the next showing picks another */
  lastVariant?: number
}

/** users/{uid}/images/{imageId} */
export interface StoredImage {
  id: string
  data: string // data URL, base64 WebP
  width: number
  height: number
  /** A sharper copy for zooming, split over images/{id}/chunks/{0…chunks-1} (see lib/image). */
  hires?: HiresMeta
}

export interface HiresMeta {
  width: number
  height: number
  chunks: number
}

/** users/{uid}/reviews/{id} */
export interface ReviewLog {
  cardId: string
  deckId: string
  rating: Rating
  at: number
}

export const CARD_TYPE_LABEL: Record<CardType, string> = {
  basic: 'רגיל',
  cloze: 'השלמה',
  image: 'תמונה',
  problem: 'בעיה',
}

/** Leech = STUDY.leechLapses or more "שוב" since the card was last edited. */
export { isLeech } from './effective'
