import { useState, type CSSProperties } from 'react'
import { useHiresImage, useImage } from '../data/store'
import { checkAnswer, type AnswerVerdict } from '../lib/answerMatch'
import { plainBidi } from '../lib/bidi'
import { answerFit, questionFit } from '../lib/fit'
import { DEFAULT_PROMPT, hitTarget, targetLabel, targetMasks, targetNumber, wantsTyping, type ImageAttempt } from '../lib/occlusion'
import type { Card, ProblemVariant } from '../lib/types'
import { useMedia } from '../lib/useMedia'
import { Icon } from './Icon'
import { OcclusionImage } from './OcclusionImage'
import { RichText } from './RichText'
import { Button } from './ui'
import { ZoomViewer } from './ZoomViewer'

/** CSS variables that scale the question / answer text to the amount of content. */
function fitVars(q: string | undefined, a: string | undefined): CSSProperties {
  return { '--qfit': questionFit(q), '--afit': answerFit(a) } as CSSProperties
}

function TagLine({ tags }: { tags: string[] }) {
  return <span dir="auto">{tags.join(' · ')}</span>
}

/** A short plain-text line (title, prompt): direction from the whole text, arrows mirrored in Hebrew. */
function PlainLine({ text, className }: { text: string; className?: string }) {
  const b = plainBidi(text)
  return (
    <span className={className} dir={b.dir ?? 'auto'}>
      {b.text}
    </span>
  )
}

/** An image picked in the editor and not saved yet (preview), or null when it is being removed. */
export type AnswerImagePreview = { src: string; width: number; height: number } | null

/**
 * The picture on the answer side of a basic or cloze card (card.imageId), with a zoom button.
 * The editor preview passes the picked, not yet saved image.
 */
function AnswerImage({ imageId, preview }: { imageId?: string; preview?: AnswerImagePreview }) {
  const [zoom, setZoom] = useState(false)
  const stored = useImage(preview === undefined ? imageId : undefined)
  const zoomed = useHiresImage(preview === undefined ? imageId : undefined, zoom)
  const img = preview === undefined ? stored : preview ? { ...preview, loading: false } : null
  if (!img || (!img.src && !img.loading)) return null
  const aspect = img.width && img.height ? img.width / img.height : 4 / 3
  return (
    <div className="answer-img occ-zoomable" onClick={(e) => e.stopPropagation()}>
      {img.src ? <img src={img.src} alt="" width={img.width} height={img.height} /> : <div className="answer-img__loading" style={{ aspectRatio: aspect }} />}
      {img.src && (
        <button type="button" className="occ-zoom-btn" aria-label="הגדלת התמונה" onClick={() => setZoom(true)}>
          <Icon name="zoom" size={20} />
        </button>
      )}
      {zoom && img.src && (
        <ZoomViewer onClose={() => setZoom(false)}>
          <div style={{ width: `min(100%, calc((100dvh - 80px) * ${aspect}))` }}>
            <img src={zoomed.src ?? img.src} alt="" style={{ width: '100%', display: 'block' }} />
          </div>
        </ZoomViewer>
      )}
    </div>
  )
}

/** One side of a basic / cloze / image card, as shown in the study screen and editor preview. */
export function CardFace({
  card,
  revealed,
  image,
  answerImage,
}: {
  card: Card
  revealed: boolean
  image?: ImageStudy
  /** Editor preview: the answer picture picked but not saved yet (null: being removed). */
  answerImage?: AnswerImagePreview
}) {
  if (card.type === 'image') return <ImageFace card={card} revealed={revealed} study={image} />
  const picture = revealed && (answerImage !== undefined ? !!answerImage : !!card.imageId) && <AnswerImage imageId={card.imageId} preview={answerImage} />

  if (card.type === 'cloze') {
    return (
      <div className={`study-card ${revealed ? '' : 'study-card--min'}`} style={fitVars(card.text, card.back)}>
        <div className="study-card__head">
          <TagLine tags={card.tags} />
          <span style={{ color: 'var(--cloze)' }}>השלמה</span>
        </div>
        <RichText
          className="study-card__q"
          text={card.text}
          cloze={{ active: card.clozeIndex ?? 1, revealed }}
        />
        {revealed && card.back && (
          <>
            <hr className="divider" />
            <RichText className="study-card__note" text={card.back} />
          </>
        )}
        {picture}
      </div>
    )
  }

  // basic (and problem fallback)
  return (
    <div className={`study-card ${revealed ? '' : 'study-card--min'}`} style={fitVars(card.front, card.back)}>
      {card.tags.length > 0 && (
        <div className="study-card__head">
          <TagLine tags={card.tags} />
        </div>
      )}
      <RichText className={`study-card__q ${revealed ? 'study-card__q--answered' : ''}`} text={card.front} />
      {revealed && (
        <>
          <hr className="divider" />
          <RichText className="study-card__a" text={card.back} />
          {picture}
        </>
      )}
    </div>
  )
}

/** Study-screen state of an image card (the editor preview has none). */
export interface ImageStudy {
  /** Hide one: box ids of the image already asked this session, kept covered. */
  covered?: ReadonlySet<string>
  attempt: ImageAttempt
  setAttempt: (a: ImageAttempt) => void
  /** Reveal the answer (after typing / tapping). */
  submit: () => void
}

const VERDICT: Record<AnswerVerdict, { text: string; tone: string }> = {
  correct: { text: 'נכון', tone: 'good' },
  close: { text: 'כמעט: שגיאת כתיב קטנה', tone: 'hard' },
  wrong: { text: 'לא נכון', tone: 'again' },
  empty: { text: 'לא נכתבה תשובה', tone: 'again' },
}

function ImageFace({ card, revealed, study }: { card: Card; revealed: boolean; study?: ImageStudy }) {
  const [zoom, setZoom] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [fits, setFits] = useState(true)
  const img = useImage(card.imageId)
  const zoomed = useHiresImage(card.imageId, zoom)
  const touch = useMedia('(pointer: coarse)')
  const mode = card.occlusionMode ?? 'hideOne'
  const direction = card.direction ?? 'name'
  const masks = card.masks ?? []
  const targets = targetMasks(masks, card.maskId)
  const label = targetLabel(targets)
  const number = targetNumber(masks, card.maskId)
  const attempt = study?.attempt
  const typing = !!study && wantsTyping(card)
  const tap = revealed && attempt?.tap ? { ...attempt.tap, hit: hitTarget(targets, attempt.tap) } : undefined
  const verdict = revealed && typing && attempt?.typed !== undefined ? checkAnswer(attempt.typed, targets.map((m) => m.label)) : undefined
  const othersCovered = masks.some((m) => !targets.includes(m) && (m.cover || direction === 'locate' || mode === 'hideAll' || study?.covered?.has(m.id)))
  const prompt = direction === 'locate' && label ? `איפה ${label}?` : card.prompt || DEFAULT_PROMPT
  const notes = [...new Set(targets.map((m) => m.note?.trim()).filter((x): x is string => !!x))]
  const onTap = !revealed && direction === 'locate' && study ? (p: { x: number; y: number }) => (study.setAttempt({ tap: p }), study.submit()) : undefined

  const image = (src: string | null, w: number | undefined, h: number | undefined, main: boolean) => (
    <OcclusionImage
      src={src}
      width={w}
      height={h}
      masks={masks}
      targetKey={card.maskId}
      mode={mode}
      revealStyle={card.revealStyle}
      revealed={revealed}
      direction={direction}
      covered={study?.covered}
      showAll={showAll}
      onTap={main ? onTap : undefined}
      tap={tap}
      onLabelFit={main ? setFits : undefined}
      caption={img.loading ? 'טוען תמונה…' : img.missing ? 'תמונה לדוגמה' : undefined}
    />
  )
  const aspect = img.width && img.height ? img.width / img.height : 1
  // The label is shown once: in its box when it fits (typed-label style), otherwise here.
  const labelBelow = direction === 'name' && !!label && (card.revealStyle === 'image' || !fits)
  return (
    <div className="study-card study-card--tight">
      <div className="study-card__head" style={{ padding: '0 4px' }}>
        <PlainLine text={prompt} />
      </div>
      <div
        className="occ-zoomable occ-fit"
        style={{ '--aspect': aspect } as CSSProperties}
        onClick={
          revealed && othersCovered
            ? (e) => {
                // Answer side: a tap on the image shows / hides the other boxes (instead of flipping back).
                e.stopPropagation()
                setShowAll((v) => !v)
              }
            : undefined
        }
      >
        {image(img.src, img.width, img.height, true)}
        {img.src && (
          <button
            type="button"
            className="occ-zoom-btn"
            aria-label="הגדלת התמונה"
            onClick={(e) => {
              e.stopPropagation()
              setZoom(true)
            }}
          >
            <Icon name="zoom" size={20} />
          </button>
        )}
      </div>
      {zoom && (
        <ZoomViewer onClose={() => setZoom(false)}>
          <div style={{ width: `min(100%, calc((100dvh - 80px) * ${aspect}))` }}>{image(zoomed.src ?? img.src, img.width, img.height, false)}</div>
        </ZoomViewer>
      )}
      {!revealed && direction === 'locate' && study && <div className="faint occ-face__hint">הקישו על המקום בתמונה</div>}
      {!revealed && typing && study && (
        <form
          className="row occ-type"
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault()
            study.submit()
          }}
        >
          <input
            className="input"
            dir="auto"
            autoFocus={!touch}
            enterKeyHint="done"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            aria-label="התשובה"
            placeholder="מה מוסתר כאן?"
            value={attempt?.typed ?? ''}
            onChange={(e) => study.setAttempt({ typed: e.target.value })}
          />
          <Button type="submit" variant="primary">
            בדיקה
          </Button>
        </form>
      )}
      {revealed && (
        <div className="stack occ-answer">
          {labelBelow && (
            <div className="row occ-answer__label">
              {card.revealStyle !== 'image' && <span className="occ-num">{number}</span>}
              <bdi>{label}</bdi>
            </div>
          )}
          {tap && (
            <div className={`occ-verdict occ-verdict--${tap.hit ? 'good' : 'again'}`}>{tap.hit ? 'בול, זה המקום' : 'לא שם. המקום הנכון מסומן'}</div>
          )}
          {direction === 'locate' && !tap && study && <div className="faint">לא סומן מקום</div>}
          {verdict && (
            <div className={`occ-verdict occ-verdict--${VERDICT[verdict].tone}`}>
              {verdict !== 'empty' && (
                <>
                  <bdi dir="auto">{attempt?.typed}</bdi> ·{' '}
                </>
              )}
              {VERDICT[verdict].text}
            </div>
          )}
          {othersCovered && (
            <button
              type="button"
              className="link-btn occ-answer__toggle"
              onClick={(e) => {
                e.stopPropagation()
                setShowAll((v) => !v)
              }}
            >
              {showAll ? 'הסתרת שאר התוויות' : 'הצגת כל התמונה'}
            </button>
          )}
          {notes.map((n, i) => (
            <RichText key={i} className="study-card__note" text={n} />
          ))}
          {card.extra?.trim() && <RichText className="study-card__note" text={card.extra} />}
        </div>
      )}
    </div>
  )
}

/* ─────────── Problem ─────────── */

export function ProblemPrompt({
  card,
  variant,
  variantIndex,
}: {
  card: Card
  variant: ProblemVariant
  variantIndex: number
}) {
  const total = card.variants?.length ?? 1
  return (
    <div className="study-card" style={{ padding: '22px 20px', gap: 16, ...fitVars(undefined, variant.front) }}>
      <div className="study-card__head">
        <span dir="auto">בעיה{card.group ? ` · ${card.group}` : ''}</span>
        {total > 1 && (
          <span className="badge">
            גרסה {variantIndex + 1} מתוך {total}
          </span>
        )}
      </div>
      <RichText className="study-card__a" text={variant.front} />
      <div className="paper-hint">
        <Icon name="pencil" size={16} />
        פתור על דף לפני חשיפת הפתרון
      </div>
    </div>
  )
}

export function ProblemSteps({ variant, shown }: { variant: ProblemVariant; shown: number }) {
  return (
    <div className="steps">
      {variant.steps.map((s, i) =>
        i < shown ? (
          <div className="step" key={i}>
            <span className="step__n">{i + 1}</span>
            <div className="step__body">
              {s.title && (
                <div className="step__title" dir={plainBidi(s.title).dir ?? 'auto'}>
                  {plainBidi(s.title).text}
                </div>
              )}
              <RichText className="step__text" text={s.body} />
            </div>
          </div>
        ) : i === shown ? (
          <div className="step step--locked" key={i}>
            <span className="step__n">{i + 1}</span>
            <div className="step__placeholder" />
          </div>
        ) : null,
      )}
    </div>
  )
}
