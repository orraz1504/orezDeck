import { deleteField } from 'firebase/firestore'
import { useEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CardFace, ProblemPrompt, ProblemSteps, type AnswerImagePreview } from '../components/CardFace'
import { Icon } from '../components/Icon'
import { RichField } from '../components/RichField'
import { Button, Field, IconButton, Spinner, Segmented, TagInput, useToast } from '../components/ui'
import { addCards, applyDeletion, applyNotePlan, deleteImages, newId, saveImage, updateCard, updateCards, useCards, useDeck, useDecks, useImage } from '../data/store'
import { ALLOWED_IMAGE_TYPES, compressImageSet, type CompressedSet } from '../lib/image'
import { clozeIndices, wrapCloze } from '../lib/cloze'
import { carryFields, detachCloze, staleKeys } from '../lib/convertCard'
import { orderTags, recentTags, recordTags } from '../lib/recentTags'
import { goBack, leaveToStudy, returnPath } from '../lib/nav'
import { changesContent, planCardDeletion, planClozeNote, resetLeechOnEdit } from '../lib/notes'
import { CARD_TYPE_LABEL, type Card, type CardType, type ProblemVariant } from '../lib/types'

const TYPES: CardType[] = ['basic', 'cloze', 'image', 'problem']
const emptyVariant = (): ProblemVariant => ({ front: '', steps: [{ title: '', body: '' }] })

/** Waits for the deck and its cards so the form can initialise from the stored card. */
export function CardEditorPage() {
  const { deckId, cardId } = useParams()
  const { loading: decksLoading } = useDecks()
  const { loading } = useCards(deckId)
  if (loading || decksLoading) return <Spinner label="טוען…" />
  return <CardEditor key={cardId ?? 'new'} />
}

function CardEditor() {
  const { deckId = '', cardId } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { deck } = useDeck(deckId)
  const { decks } = useDecks()
  const { cards } = useCards(deckId)
  const [toast, showToast] = useToast()

  const existing = cardId ? cards.find((c) => c.id === cardId) : undefined
  const isNew = !cardId

  const [type, setType] = useState<CardType>(existing?.type ?? (params.get('type') as CardType) ?? 'basic')
  const [targetDeck, setTargetDeck] = useState(deckId)
  const [front, setFront] = useState(existing?.front ?? '')
  const [back, setBack] = useState(existing?.back ?? '')
  const [text, setText] = useState(existing?.text ?? '')
  const [tags, setTags] = useState<string[]>(existing?.tags ?? [])
  const [group, setGroup] = useState(existing?.group ?? '')
  const [variants, setVariants] = useState<ProblemVariant[]>(existing?.variants ?? [emptyVariant()])
  const [previewVariant, setPreviewVariant] = useState(0)
  const [busy, setBusy] = useState(false)

  /* ── Picture on the answer side (basic / cloze): the stored one, a newly picked one, or removed ── */
  const [picked, setPicked] = useState<CompressedSet | null>(null)
  const [pictureRemoved, setPictureRemoved] = useState(false)
  const [pictureBusy, setPictureBusy] = useState(false)
  const [pictureError, setPictureError] = useState<string | null>(null)
  const pictureRef = useRef<HTMLInputElement>(null)
  const storedPicture = useImage(existing?.imageId)
  const hasPicture = !!picked || (!!existing?.imageId && !pictureRemoved)
  const pickPicture = async (file: Blob | null | undefined) => {
    if (!file) return
    setPictureBusy(true)
    setPictureError(null)
    try {
      setPicked(await compressImageSet(file))
      setPictureRemoved(false)
    } catch (e) {
      setPictureError(e instanceof Error ? e.message : 'לא הצלחתי לקרוא את התמונה')
    } finally {
      setPictureBusy(false)
    }
  }
  const removePicture = () => {
    setPicked(null)
    setPictureRemoved(true)
  }
  // Ctrl+V of an image (not text) attaches it as the answer picture.
  const takesPicture = type === 'basic' || type === 'cloze'
  useEffect(() => {
    if (!takesPicture) return
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))
      if (!item) return
      e.preventDefault()
      void pickPicture(item.getAsFile())
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  // Tag suggestions for the deck the card goes to: most recently used first.
  const { cards: destCards } = useCards(targetDeck)
  // Read on every render (cheap), so "שמירה והוספת עוד" shows the tags just used first.
  const allTags = orderTags(destCards, recentTags(targetDeck))
  const clozeNums = clozeIndices(text)

  // Gone (deleted elsewhere): back to the session it was opened from, or to the deck.
  if (cardId && !existing && cards.length) return <Navigate to={returnPath(params) ?? `/deck/${deckId}`} replace />
  if (existing?.type === 'image') return <Navigate to={`/deck/${deckId}/occlusion/${existing.noteId ?? existing.id}${location.search}`} replace state={location.state} />

  const cleanVariants = variants
    .map((v) => ({ front: v.front.trim(), steps: v.steps.filter((s) => s.title.trim() || s.body.trim()) }))
    .filter((v) => v.front)

  const valid =
    type === 'basic' ? !!front.trim() && (!!back.trim() || hasPicture) : type === 'cloze' ? clozeNums.length > 0 : type === 'problem' ? cleanVariants.length > 0 : false

  const save = async (addAnother: boolean) => {
    if (!valid) return
    setBusy(true)
    const dest = isNew ? targetDeck : deckId
    // The answer picture: a newly picked one is uploaded; one that was replaced or removed is
    // deleted afterwards (unless another card still uses it).
    const oldPicture = existing?.imageId
    const picture = !takesPicture ? undefined : picked ? saveImage(picked.image, picked.hires) : pictureRemoved ? undefined : oldPicture
    const dropPicture = !!oldPicture && picture !== oldPicture
    // Type changed: the old type's fields are removed (progress and the card id are kept).
    const converting = !!existing && existing.type !== type
    const unset = Object.fromEntries((existing ? staleKeys(existing, type) : []).map((k) => [k, deleteField()])) as Partial<Card>
    try {
      if (type === 'cloze') {
        const noteId = existing?.noteId ?? (existing ? existing.id : newId())
        // A card turning into a cloze becomes the text's first cloze card (keeping its progress).
        const siblings = !existing
          ? []
          : converting
            ? [{ ...existing, clozeIndex: clozeNums[0] }]
            : cards.filter((c) => (existing.noteId ? c.noteId === existing.noteId : c.id === existing.id))
        const plan = resetLeechOnEdit(planClozeNote(siblings, noteId, { text: text.trim(), back: back.trim(), tags, imageId: picture }), siblings)
        if (!picture && dropPicture) plan.update = plan.update.map((u) => ({ ...u, patch: { ...u.patch, imageId: deleteField() as unknown as string } }))
        if (converting) plan.update = plan.update.map((u) => (u.id === existing!.id ? { ...u, patch: { ...unset, ...u.patch, lapsesSinceEdit: 0 } } : u))
        await applyNotePlan(dest, plan)
      } else {
        const data: Partial<Card> =
          type === 'basic'
            ? { type, front: front.trim(), back: back.trim(), tags, ...(picture ? { imageId: picture } : {}) }
            : { type, front: front.trim() || group.trim() || cleanVariants[0].front.slice(0, 80), group: group.trim() || undefined, variants: cleanVariants, tags }
        if (existing) {
          const patch = converting || changesContent(existing, data) || dropPicture ? { ...unset, ...data, lapsesSinceEdit: 0 } : data
          await updateCard(deckId, existing.id, !picture && oldPicture ? { ...patch, imageId: deleteField() as unknown as string } : patch)
          // A cloze card leaving its text: the rest of the text no longer hides that cloze.
          if (converting) {
            const detach = detachCloze(existing, cards)
            if (detach.length) await updateCards(deckId, detach.map((d) => ({ id: d.id, patch: { text: d.text } })))
          }
        } else await addCards(dest, [data as Card])
      }
      // Its other cloze cards still use the picture, unless this card just left the text.
      const sharesNote = (c: Card) => type === 'cloze' && !!existing?.noteId && c.noteId === existing.noteId
      recordTags(dest, tags)
      if (dropPicture && !cards.some((c) => c.imageId === oldPicture && c.id !== existing?.id && !sharesNote(c))) deleteImages([oldPicture])
      if (addAnother) {
        setFront('')
        setBack('')
        setText('')
        setPicked(null)
        setPictureRemoved(false)
        setVariants([emptyVariant()])
        showToast('הכרטיס נשמר')
        window.scrollTo({ top: 0 })
      } else {
        if (!leaveToStudy(navigate, params, location.state)) navigate(`/deck/${dest}`)
      }
    } finally {
      setBusy(false)
    }
  }

  /**
   * Switching type carries the content over (e.g. a basic question becomes the cloze text), so
   * an existing card can be converted without retyping it. Image cards have their own editor:
   * an existing card is replaced by the new image card once that is saved.
   */
  const switchType = (t: CardType) => {
    if (t === type) return
    if (t === 'image') {
      if (!existing) return navigate(`/deck/${deckId}/occlusion/new`)
      if (!confirm('להפוך לכרטיס תמונה? כרטיס התמונה שתיצרו יחליף את הכרטיס הזה, וההתקדמות שלו לא תעבור.')) return
      const q = new URLSearchParams(location.search)
      q.set('replace', existing.id)
      return navigate(`/deck/${deckId}/occlusion/new?${q}`, { replace: true, state: location.state })
    }
    const next = carryFields(type, t, { front, back, text, variants }, existing?.type === 'cloze' ? existing.clozeIndex : clozeNums[0])
    setFront(next.front)
    setBack(next.back)
    setText(next.text)
    setVariants(next.variants)
    setPreviewVariant(0)
    setType(t)
  }

  /** Cancel / back: to the study session it came from, else back in history. */
  const cancel = () => {
    if (!leaveToStudy(navigate, params, location.state)) goBack(navigate, `/deck/${deckId}`)
  }

  const remove = async () => {
    if (!existing) return
    const siblings = existing.noteId ? cards.filter((c) => c.noteId === existing.noteId) : [existing]
    const msg = siblings.length > 1 ? `למחוק את הטקסט ואת כל ${siblings.length} כרטיסי ההשלמה שלו?` : 'למחוק את הכרטיס?'
    if (!confirm(msg)) return
    // Also deletes the answer picture, once no other card uses it.
    await applyDeletion(deckId, planCardDeletion(siblings, cards, new Set()))
    // From a session: it skips the deleted card(s) and goes on.
    if (!leaveToStudy(navigate, params, location.state)) navigate(`/deck/${deckId}`, { replace: true })
  }

  /* ─────────── Preview ─────────── */

  const previewCard: Card = {
    id: 'preview',
    type,
    front,
    back,
    text,
    clozeIndex: clozeNums[0] ?? 1,
    imageId: existing?.imageId,
    tags,
    group,
    variants,
    createdAt: 0,
    mastery: 0,
    lastSeen: null,
    lapses: 0,
    seenInRound: 0,
    lastRating: null,
  }
  const pv = variants[Math.min(previewVariant, variants.length - 1)]
  const previewPicture: AnswerImagePreview | undefined = picked ? { src: picked.image.data, width: picked.image.width, height: picked.image.height } : pictureRemoved ? null : undefined

  const pvIndex = Math.min(previewVariant, variants.length - 1)
  const preview = (
    <>
      <span className="preview-label" style={{ fontWeight: 600, color: 'var(--ink)' }}>
        תצוגה מקדימה
      </span>
      <div className="preview-sides">
        <div className="stack" style={{ gap: 6 }}>
          <span className="preview-label">צד שאלה</span>
          {type === 'problem' ? (
            <ProblemPrompt card={previewCard} variant={pv} variantIndex={pvIndex} />
          ) : (
            <CardFace card={previewCard} revealed={false} />
          )}
        </div>
        <div className="stack" style={{ gap: 6 }}>
          <span className="preview-label">צד תשובה</span>
          {type === 'problem' ? (
            pv.steps.some((st) => st.title || st.body) ? (
              <ProblemSteps variant={pv} shown={pv.steps.length} />
            ) : (
              <div className="faint" style={{ fontSize: 13 }}>
                עוד אין שלבי פתרון
              </div>
            )
          ) : (
            <CardFace card={previewCard} revealed answerImage={previewPicture} />
          )}
        </div>
      </div>
      {type === 'cloze' && clozeNums.length > 1 && (
        <div className="faint" style={{ fontSize: 12.5 }}>
          ייווצרו {clozeNums.length} כרטיסים, אחד לכל השלמה. התצוגה מציגה את c{clozeNums[0]}.
        </div>
      )}
      <div className="faint desktop-only" style={{ fontSize: 12.5 }}>
        התצוגה מתעדכנת בזמן ההקלדה
      </div>
    </>
  )

  /* ─────────── Form ─────────── */

  const clozeButton = ({ getEl, replace }: { getEl: () => HTMLTextAreaElement | null; replace: (v: string, c?: number) => void }) => (
    <>
      <button
        type="button"
        className="toolbar__btn toolbar__btn--cloze"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          const el = getEl()
          if (!el) return
          const next = wrapCloze(text, el.selectionStart, el.selectionEnd)
          replace(next, el.selectionEnd + (next.length - text.length))
        }}
      >
        […] השלמה
      </button>
      <span className="toolbar__sep" />
    </>
  )

  const form = (
    <div className="editor-form">
      <Segmented
        value={type}
        onChange={switchType}
        options={TYPES.map((t) => ({ value: t, label: CARD_TYPE_LABEL[t] }))}
        className="type-picker"
      />

      {isNew && decks.length > 1 && (
        <Field label="חפיסה">
          <select className="select" value={targetDeck} onChange={(e) => setTargetDeck(e.target.value)}>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </Field>
      )}

      {type === 'basic' && (
        <>
          <Field label="צד שאלה">
            <RichField value={front} onChange={setFront} rows={2} autoFocus={isNew} placeholder="מהו ה-cardiac output במנוחה?" />
          </Field>
          <Field label="צד תשובה" hint={<>נוסחאות ב-<bdi>LaTeX</bdi> בין סימני $</>}>
            <RichField value={back} onChange={setBack} rows={4} placeholder="$CO = HR \times SV$" />
          </Field>
        </>
      )}

      {type === 'cloze' && (
        <>
          <Field label="טקסט" hint='סמנו מילה והקישו "השלמה"'>
            <RichField
              value={text}
              onChange={setText}
              rows={4}
              autoFocus={isNew}
              extra={clozeButton}
              placeholder="לפי חוק Frank–Starling, עלייה ב-{{c1::EDV}} מגבירה את נפח הפעימה."
            />
          </Field>
          {text && clozeNums.length === 0 && (
            <div style={{ color: 'var(--hard)', fontSize: 13 }}>
              אין עדיין השלמות. סמנו טקסט ולחצו "[…] השלמה", או כתבו <span dir="ltr">{'{{c1::…}}'}</span>.
            </div>
          )}
          <Field label="הערה בצד התשובה (לא חובה)">
            <RichField value={back} onChange={setBack} rows={2} placeholder="מתיחה גדולה יותר של סיבי השריר…" />
          </Field>
        </>
      )}

      {type === 'problem' && (
        <>
          <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
            <div style={{ flex: 1 }}>
              <Field label="כותרת (לרשימה)">
                <input className="input" dir="auto" enterKeyHint="next" value={front} onChange={(e) => setFront(e.target.value)} placeholder="מבחן z לממוצע" />
              </Field>
            </div>
            <div style={{ flex: 1 }}>
              <Field label="קבוצה">
                <input className="input" dir="auto" enterKeyHint="next" autoCapitalize="off" value={group} onChange={(e) => setGroup(e.target.value)} placeholder="z-test" />
              </Field>
            </div>
          </div>
          <div className="faint" style={{ fontSize: 13, lineHeight: 1.6 }}>
            כל וריאציה היא אותה בעיה עם נתונים אחרים. בכל הצגה של הכרטיס תופיע וריאציה אחרת.
          </div>
          {variants.map((v, vi) => {
            const setV = (patch: Partial<ProblemVariant>) => setVariants(variants.map((x, i) => (i === vi ? { ...x, ...patch } : x)))
            return (
              <div className="variant-box" key={vi} onFocusCapture={() => setPreviewVariant(vi)}>
                <div className="variant-box__head">
                  <span>וריאציה {vi + 1}</span>
                  {variants.length > 1 && (
                    <Button size="sm" variant="ghost" icon="trash" onClick={() => setVariants(variants.filter((_, i) => i !== vi))}>
                      הסרה
                    </Button>
                  )}
                </div>
                <Field label="השאלה">
                  <RichField value={v.front} onChange={(front) => setV({ front })} rows={3} placeholder="במדגם של 36 סטודנטים… טבלת נתונים: | $n = 36$ | $\bar{x} = 128$ |" />
                </Field>
                {v.steps.map((s, si) => {
                  const setS = (patch: Partial<typeof s>) => setV({ steps: v.steps.map((x, i) => (i === si ? { ...x, ...patch } : x)) })
                  return (
                    <div key={si} className="stack" style={{ gap: 6 }}>
                      <div className="row" style={{ gap: 8 }}>
                        <span className="step__n" style={{ padding: 0 }}>
                          {si + 1}
                        </span>
                        <input className="input" dir="auto" enterKeyHint="next" value={s.title} onChange={(e) => setS({ title: e.target.value })} placeholder="כותרת השלב (השערות, הצבה…)" />
                        {v.steps.length > 1 && <IconButton icon="close" label="הסרת שלב" onClick={() => setV({ steps: v.steps.filter((_, i) => i !== si) })} />}
                      </div>
                      <RichField value={s.body} onChange={(body) => setS({ body })} rows={2} placeholder="$$z = \frac{\bar{x} - \mu_0}{\sigma/\sqrt{n}}$$" />
                    </div>
                  )
                })}
                <Button size="sm" variant="soft" onClick={() => setV({ steps: [...v.steps, { title: '', body: '' }] })}>
                  + שלב
                </Button>
              </div>
            )
          })}
          <Button
            onClick={() => {
              setVariants([...variants, emptyVariant()])
              setPreviewVariant(variants.length)
            }}
          >
            + וריאציה
          </Button>
        </>
      )}

      {takesPicture && (
        <Field label="תמונה בצד התשובה (לא חובה)" hint={hasPicture ? undefined : 'אפשר גם להדביק'}>
          <input
            ref={pictureRef}
            type="file"
            accept={ALLOWED_IMAGE_TYPES.join(',')}
            hidden
            onChange={(e) => {
              void pickPicture(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          {hasPicture ? (
            <div className="row answer-pick" style={{ gap: 10 }}>
              <img src={picked?.image.data ?? storedPicture.src ?? undefined} alt="" className="answer-pick__thumb" />
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <Button size="sm" icon="image" onClick={() => pictureRef.current?.click()} disabled={pictureBusy}>
                  החלפה
                </Button>
                <Button size="sm" variant="ghost" icon="trash" onClick={removePicture} style={{ color: 'var(--again)' }}>
                  הסרה
                </Button>
              </div>
            </div>
          ) : (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <Button size="sm" icon="image" onClick={() => pictureRef.current?.click()} disabled={pictureBusy}>
                {pictureBusy ? 'מכווץ…' : 'הוספת תמונה'}
              </Button>
              {typeof navigator !== 'undefined' && !!navigator.clipboard && 'read' in navigator.clipboard && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="paste"
                  disabled={pictureBusy}
                  onClick={async () => {
                    try {
                      for (const item of await navigator.clipboard.read()) {
                        const t = item.types.find((x) => x.startsWith('image/'))
                        if (t) return void pickPicture(await item.getType(t))
                      }
                      setPictureError('אין תמונה בלוח.')
                    } catch {
                      setPictureError('הדפדפן לא איפשר לקרוא מהלוח.')
                    }
                  }}
                >
                  הדבקה
                </Button>
              )}
            </div>
          )}
          {pictureError && <div style={{ color: 'var(--again)', fontSize: 13.5 }}>{pictureError}</div>}
        </Field>
      )}

      <Field label="תגיות">
        <TagInput tags={tags} onChange={setTags} suggestions={allTags} />
      </Field>

      {existing && (
        <div className="faint row" style={{ gap: 10, fontSize: 13, flexWrap: 'wrap' }}>
          <span>רמת שליטה {existing.mastery}</span>·<span>"שוב" {existing.lapses} פעמים</span>
          {existing.lapses >= 3 && <span style={{ color: 'var(--again)' }}>· עלוקה: כדאי לשכתב</span>}
        </div>
      )}

      {/* Mobile preview below the form */}
      <div className="editor-preview-pane mobile-only">{preview}</div>

      {/* Mobile: save buttons at the end of the form too (the top bar has only "שמירה") */}
      <div className="row mobile-only" style={{ gap: 8 }}>
        {isNew && (
          <Button size="lg" className="spacer" disabled={!valid || busy} onClick={() => save(true)}>
            שמירה והוספת עוד
          </Button>
        )}
        <Button variant="primary" size="lg" className="spacer" disabled={!valid || busy} onClick={() => save(false)}>
          שמירה
        </Button>
      </div>

      {existing && (
        <Button variant="ghost" icon="trash" onClick={remove} style={{ color: 'var(--again)', alignSelf: 'flex-start' }}>
          מחיקת הכרטיס
        </Button>
      )}
    </div>
  )

  const title = isNew ? 'כרטיס חדש' : 'עריכת כרטיס'

  return (
    <div className="stack" style={{ minHeight: '100dvh' }}>
      {/* Mobile header */}
      <div className="topbar mobile-only">
        <IconButton icon="close" label="ביטול" onClick={cancel} />
        <div className="topbar__title">{title}</div>
        <button type="button" className="topbar__action" disabled={!valid || busy} onClick={() => save(false)} style={!valid ? { color: 'var(--ink3)' } : undefined}>
          שמירה
        </button>
      </div>

      {/* Desktop header */}
      <div className="editor-head desktop-only">
        <div className="row" style={{ gap: 12 }}>
          <button type="button" className="icon-btn" aria-label="חזרה" onClick={cancel}>
            <Icon name="back" size={20} />
          </button>
          <span style={{ fontSize: 17, fontWeight: 600 }}>{title}</span>
          <span className="faint" style={{ fontSize: 14 }}>
            <bdi>{deck?.name}</bdi>
          </span>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {isNew && (
            <Button size="sm" disabled={!valid || busy} onClick={() => save(true)} style={{ height: 38 }}>
              שמירה והוספת עוד
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={!valid || busy} onClick={() => save(false)} style={{ height: 38, padding: '0 18px' }}>
            שמירה
          </Button>
        </div>
      </div>

      <div className="editor-split">
        {form}
        <div className="editor-preview-pane desktop-only">{preview}</div>
      </div>
      {toast}
    </div>
  )
}
