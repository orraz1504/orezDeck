import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { OcclusionCanvas, type CanvasTool } from '../components/OcclusionCanvas'
import { OcrReview, type ReviewDraft } from '../components/OcrReview'
import { Button, Checkbox, Field, IconButton, Spinner, Kbd, ProgressBar, Segmented, TagInput } from '../components/ui'
import { applyDeletion, applyNotePlan, deleteImages, newId, saveImage, updateCards, useCards, useDeck, useDecks, useImage } from '../data/store'
import { ALLOWED_IMAGE_TYPES, compressImageSet, dataUrlToBlob, type CompressedImage } from '../lib/image'
import { overlapRatio } from '../lib/ocr/labels'
import { finalMasks, masksFromDetected } from '../lib/ocr/review'
import { planCardDeletion, planOcclusionNote } from '../lib/notes'
import { detachCloze } from '../lib/convertCard'
import { orderTags, recentTags, recordTags } from '../lib/recentTags'
import { DEFAULT_PROMPT, targetsOf } from '../lib/occlusion'
import { MAX_EXTRA, MAX_HINT, MAX_LABEL, MAX_MASK_NOTE, MAX_MASKS, type Mask, type OcclusionMode, type RevealStyle } from '../lib/types'
import { useIsDesktop, useMedia } from '../lib/useMedia'
import { goBack, leaveToStudy } from '../lib/nav'

/**
 * Image occlusion editor. A picked / pasted image is compressed in the browser
 * (WebP, ≤1400 px, ~300 KB) and saved to users/{uid}/images when the cards are
 * saved. Boxes (relative 0–1) and settings are saved in the image's note doc. A freshly
 * picked image is run through text detection at once; the rarely changed settings are folded
 * away under "הגדרות".
 */
/** A group left with one box is no group. */
function soloGroups(masks: Mask[]): Mask[] {
  const count = new Map<string, number>()
  for (const m of masks) if (m.group && !m.cover) count.set(m.group, (count.get(m.group) ?? 0) + 1)
  return masks.map((m) => (m.group && (m.cover || count.get(m.group)! < 2) ? { ...m, group: undefined } : m))
}

/** Waits for the deck and its cards so the form can initialise from the stored card. */
export function OcclusionEditorPage() {
  const { deckId, noteId } = useParams()
  const { loading: decksLoading } = useDecks()
  const { loading } = useCards(deckId)
  if (loading || decksLoading) return <Spinner label="טוען…" />
  return <OcclusionEditor key={noteId ?? 'new'} />
}

function OcclusionEditor() {
  const { deckId = '', noteId: routeNoteId } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const desktop = useIsDesktop()
  const touch = useMedia('(pointer: coarse)')
  const { deck } = useDeck(deckId)
  const { cards, notes } = useCards(deckId)

  const isNew = !routeNoteId || routeNoteId === 'new'
  /** A non-image card of this deck that the new image card replaces (type changed in the card editor). */
  const replaceId = isNew ? params.get('replace') : null
  const replacing = replaceId ? cards.find((c) => c.id === replaceId && c.type !== 'image') : undefined
  const siblings = useMemo(
    () => (isNew ? [] : cards.filter((c) => c.type === 'image' && (c.noteId === routeNoteId || c.id === routeNoteId))),
    [cards, isNew, routeNoteId],
  )
  const first = siblings[0]
  /** The note doc, when the image has one (older images keep everything on their cards). */
  const noteDoc = first?.noteId ? notes.find((n) => n.id === first.noteId) : undefined

  const [imageId] = useState<string | null>(first?.imageId ?? null)
  /** Newly picked image, compressed, not saved yet. */
  const [pending, setPending] = useState<CompressedImage | null>(null)
  /** Its sharper copy for zooming (large sources only). */
  const [pendingHires, setPendingHires] = useState<CompressedImage | null>(null)
  /** The picked file before compression: OCR reads it at full quality. */
  const [pendingOriginal, setPendingOriginal] = useState<Blob | null>(null)
  /** "Auto-detect labels": running, or reviewing the result over the editor. */
  const [ocr, setOcr] = useState<
    { phase: 'working'; progress: number; loading: boolean } | { phase: 'review'; draft: ReviewDraft; error?: string } | null
  >(null)
  const [compressing, setCompressing] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  /** A neutral message under the image (e.g. detection found no text). */
  const [notice, setNotice] = useState<string | null>(null)
  const [masks, setMasks] = useState<Mask[]>(first?.masks ?? [])
  /** The latest boxes, for async work (detection) started before they changed. */
  const masksRef = useRef(masks)
  useEffect(() => {
    masksRef.current = masks
  }, [masks])
  const [selected, setSelected] = useState<string | null>(null)
  // New images default to "hide all": the other labels would give the answer away.
  const [mode, setMode] = useState<OcclusionMode>(first?.occlusionMode ?? 'hideAll')
  const [revealStyle, setRevealStyle] = useState<RevealStyle>(first?.revealStyle ?? 'label')
  const [prompt, setPrompt] = useState(first?.prompt ?? DEFAULT_PROMPT)
  const [extra, setExtra] = useState(first?.extra ?? '')
  const [locate, setLocate] = useState(!!first?.locate)
  const [typeAnswer, setTypeAnswer] = useState(!!first?.typeAnswer)
  /** "קיבוץ": the box whose group the next tapped box joins. */
  const [groupFrom, setGroupFrom] = useState<string | null>(null)
  const [tags, setTags] = useState<string[]>(first?.tags ?? replacing?.tags ?? [])
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Touch: draw rectangles, or scroll / move the zoomed image. */
  const [tool, setTool] = useState<CanvasTool>('draw')

  /* ── Undo: a snapshot of the rectangles before every change (last 30). ── */
  const undoStack = useRef<Mask[][]>([])
  const [undoCount, setUndoCount] = useState(0)
  const checkpoint = () => {
    undoStack.current = [...undoStack.current.slice(-29), masks]
    setUndoCount(undoStack.current.length)
  }
  const undo = () => {
    const prev = undoStack.current.pop()
    if (!prev) return
    setMasks(prev)
    setSelected(null)
    setUndoCount(undoStack.current.length)
  }
  const removeMask = (id: string | null) => {
    if (!id) return
    checkpoint()
    setMasks((m) => soloGroups(m.filter((x) => x.id !== id)))
    setSelected(null)
  }

  /* ── Groups: boxes asked together, as one card ── */
  const joinGroup = (fromId: string, toId: string) => {
    if (fromId === toId) return
    checkpoint()
    setMasks((ms) => {
      const from = ms.find((m) => m.id === fromId)
      if (!from) return ms
      const group = from.group ?? 'g' + newId().slice(0, 6)
      return soloGroups(ms.map((m) => (m.id === fromId || m.id === toId ? { ...m, group, cover: undefined } : m)))
    })
    setGroupFrom(null)
    setSelected(toId)
  }
  /** "Hide only": the box stays covered on every card of the image and gets no card itself. */
  const toggleCover = (id: string) => {
    checkpoint()
    setGroupFrom(null)
    setMasks((ms) => soloGroups(ms.map((m) => (m.id === id ? { ...m, cover: m.cover ? undefined : true, group: undefined } : m))))
  }
  const leaveGroup = (id: string) => {
    checkpoint()
    setMasks((ms) => soloGroups(ms.map((m) => (m.id === id ? { ...m, group: undefined } : m))))
  }
  /** A tap on a box while picking a group partner joins it; otherwise it just selects. */
  const select = (id: string | null) => {
    if (groupFrom && id && id !== groupFrom) joinGroup(groupFrom, id)
    else setSelected(id)
  }
  /** Per-box details (hint, note): one undo step per field visit, like labels. */
  const setDetail = (id: string, patch: Partial<Pick<Mask, 'hint' | 'note'>>) => {
    if (labelUndoFor.current !== id + ':detail') {
      checkpoint()
      labelUndoFor.current = id + ':detail'
    }
    setMasks((ms) => ms.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  }
  /** Typing a label is one undo step per field visit (snapshot at the first keystroke). */
  const labelUndoFor = useRef<string | null>(null)
  const setLabel = (id: string, label: string) => {
    if (labelUndoFor.current !== id) {
      checkpoint()
      labelUndoFor.current = id
    }
    setMasks((ms) => ms.map((x) => (x.id === id ? { ...x, label } : x)))
  }
  const endLabel = () => (labelUndoFor.current = null)

  const stored = useImage(pending ? undefined : (imageId ?? undefined))
  const src = pending?.data ?? stored.src
  const dims = pending ? { w: pending.width, h: pending.height } : stored.width ? { w: stored.width, h: stored.height! } : null
  const hasImage = !!pending || !!imageId

  /** OCR the image (the original file when there is one) and review the boxes before adding them. */
  const detect = async (file?: Blob) => {
    const blob = file ?? pendingOriginal ?? (src ? dataUrlToBlob(src) : null)
    if (!blob) return
    setNotice(null)
    setOcr({ phase: 'working', progress: 0, loading: true })
    try {
      const { detectLabels } = await import('../lib/ocr/detect')
      let last = -1
      const det = await detectLabels(blob, (f, stage) => {
        if (Math.round(f * 100) === last) return
        last = Math.round(f * 100)
        setOcr({ phase: 'working', progress: f, loading: stage === 'load' })
      })
      // Labels already covered by a rectangle aren't offered again.
      const fresh = det.labels.filter((d) => !masksRef.current.some((m) => overlapRatio(m, d) > 0.5))
      if (!fresh.length) {
        setOcr(null)
        setNotice(masksRef.current.length ? 'לא נמצא טקסט חדש בתמונה.' : 'לא נמצא טקסט בתמונה. גררו על התמונה כדי לסמן מלבנים.')
        return
      }
      setOcr({ phase: 'review', draft: { masks: masksFromDetected(fresh, () => 'm' + newId().slice(0, 8)), mode, tags } })
    } catch (e) {
      console.error('OCR failed', e)
      setOcr(null)
      setImageError(navigator.onLine ? 'הזיהוי האוטומטי נכשל.' : 'אין חיבור, ומנוע הזיהוי עוד לא נשמר במכשיר.')
    }
  }

  const loadFile = async (file: File | null | undefined) => {
    if (!file) return
    setCompressing(true)
    setImageError(null)
    setNotice(null)
    let ok = false
    try {
      const set = await compressImageSet(file)
      setPending(set.image)
      setPendingHires(set.hires)
      setPendingOriginal(file)
      ok = true
    } catch (e) {
      setImageError(e instanceof Error ? e.message : 'לא הצלחתי לקרוא את התמונה')
    } finally {
      setCompressing(false)
    }
    // A freshly picked image with no boxes yet: find its labels right away (the review lets
    // the user pick which to keep, or cancel and draw by hand).
    if (ok && !masksRef.current.length) void detect(file)
  }

  /** Phones have no Ctrl+V: read an image from the clipboard with the async Clipboard API. */
  const canReadClipboard = typeof navigator !== 'undefined' && !!navigator.clipboard && 'read' in navigator.clipboard
  const pasteFromClipboard = async () => {
    setImageError(null)
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'))
        if (type) {
          const blob = await item.getType(type)
          return loadFile(new File([blob], 'clipboard', { type }))
        }
      }
      setImageError('אין תמונה בלוח. צלמו מסך או העתיקו תמונה, ואז נסו שוב.')
    } catch {
      setImageError('הדפדפן לא איפשר לקרוא מהלוח.')
    }
  }

  // Paste from clipboard (Ctrl+V) — not while reviewing detected labels.
  const ocrOpen = useRef(false)
  ocrOpen.current = !!ocr
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (ocrOpen.current) return
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'))
      if (item) {
        e.preventDefault()
        loadFile(item.getAsFile())
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  })

  // Delete / Backspace removes the selected rectangle, Ctrl/Cmd+Z undoes (when not typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (ocr) return // the review overlay handles its own keys
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'Escape') setGroupFrom(null)
      else if ((e.key === 'Delete' || e.key === 'Backspace') && selected) removeMask(selected)
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Desktop: focus the label input of a freshly drawn rectangle (only when labels are needed).
  // Phones: never — the on-screen keyboard would open and shift the image mid-drawing;
  // the label field sits right under the image, ready to tap.
  const needsLabelsNow = revealStyle === 'label'
  useEffect(() => {
    if (!selected || !needsLabelsNow || !desktop) return
    const input = listRef.current?.querySelector<HTMLInputElement>(`[data-mask="${selected}"]`)
    if (input && !input.value) input.focus({ preventScroll: true })
  }, [selected, masks.length, desktop, needsLabelsNow])

  const addDetected = (draft: ReviewDraft) => {
    const add = finalMasks(draft.masks)
    if (add.length) {
      checkpoint()
      setMasks((ms) => [...ms, ...add].slice(0, MAX_MASKS))
    }
    setOcr(null)
  }

  const ocrOverlay =
    ocr?.phase === 'working' ? (
      <div className="ocr-overlay stack" style={{ justifyContent: 'center', padding: 24 }}>
        <div className="panel panel--md stack" style={{ padding: 20, gap: 12, maxWidth: 480, width: '100%', margin: '0 auto' }} aria-live="polite">
          <div style={{ fontWeight: 600 }}>זיהוי תוויות…</div>
          <ProgressBar value={Math.round(ocr.progress * 100)} total={100} />
          <div className="row" style={{ justifyContent: 'space-between', fontSize: 13.5 }}>
            <span className="muted">{ocr.loading ? 'טוען את מנוע הזיהוי (בפעם הראשונה בלבד)…' : 'מזהה טקסט…'}</span>
            <span className="num faint">{Math.round(ocr.progress * 100)}%</span>
          </div>
        </div>
      </div>
    ) : ocr?.phase === 'review' ? (
      <div className="ocr-overlay">
        <OcrReview
          src={src}
          width={dims?.w}
          height={dims?.h}
          draft={ocr.draft}
          onChange={(draft) => setOcr({ ...ocr, draft })}
          title="תוויות שזוהו"
          onBack={() => setOcr(null)}
          backLabel="ביטול"
          compact
          existing={masks.length}
          primaryLabel={(n) => (n ? `הוספת ${n} מלבנים` : 'לא נבחרו מלבנים')}
          onPrimary={() => addDetected(ocr.draft)}
        />
      </div>
    ) : null

  const selectedMask = masks.find((m) => m.id === selected)
  const targets = targetsOf(masks)
  const targetNo = new Map(targets.flatMap((t, i) => t.masks.map((m) => [m.id, i + 1] as const)))
  const unlabeled = targets.filter((t) => !t.label).length
  // Labels are required only when the answer side shows the typed text.
  const needsLabels = revealStyle === 'label'
  const tooMany = masks.length > MAX_MASKS
  const valid = hasImage && targets.length > 0 && !tooMany && (!needsLabels || unlabeled === 0)
  const cardCount = targets.length + (locate ? targets.filter((t) => t.label).length : 0)

  const save = async () => {
    if (!valid) return
    setBusy(true)
    const noteId = first?.noteId ?? first?.id ?? newId()
    // Upload the new image (if any); drop the one it replaces (once no other card of the deck uses it).
    const finalImageId = pending ? saveImage(pending, pendingHires) : imageId!
    const clean = (v: string | undefined, max: number) => v?.trim().slice(0, max) || undefined
    await applyNotePlan(
      deckId,
      planOcclusionNote(
        siblings,
        noteId,
        {
          imageId: finalImageId,
          masks: soloGroups(masks).map((m) => {
            const out: Mask = { id: m.id, x: m.x, y: m.y, w: m.w, h: m.h, label: m.label.trim().slice(0, MAX_LABEL), source: m.source ?? 'manual' }
            const hint = clean(m.hint, MAX_HINT)
            const note = clean(m.note, MAX_MASK_NOTE)
            if (hint) out.hint = hint
            if (note) out.note = note
            if (m.cover) out.cover = true
            else if (m.group) out.group = m.group
            return out
          }),
          occlusionMode: mode,
          revealStyle,
          prompt: prompt.trim(),
          extra: extra.trim().slice(0, MAX_EXTRA),
          locate,
          typeAnswer,
          tags,
        },
        noteDoc?.createdAt ?? first?.createdAt ?? Date.now(),
      ),
    )
    if (pending && imageId && !cards.some((c) => c.imageId === imageId && c.noteId !== noteId)) {
      deleteImages([imageId])
    }
    recordTags(deckId, tags)
    // Converted from another card type: the image card replaces it.
    if (replacing) {
      const detach = detachCloze(replacing, cards)
      await applyDeletion(deckId, planCardDeletion([replacing], cards, new Set(notes.map((n) => n.id))))
      if (detach.length) await updateCards(deckId, detach.map((d) => ({ id: d.id, patch: { text: d.text } })))
    }
    if (!leaveToStudy(navigate, params, location.state)) navigate(`/deck/${deckId}`)
  }

  /** Back / cancel: to the study session it came from, else back in history. */
  const back = () => {
    if (!leaveToStudy(navigate, params, location.state)) goBack(navigate, `/deck/${deckId}`)
  }

  const remove = async () => {
    if (!confirm(`למחוק את התמונה ואת כל ${siblings.length} הכרטיסים שלה?`)) return
    await applyDeletion(deckId, planCardDeletion(siblings, cards, new Set(notes.map((n) => n.id))))
    // From a session: it skips the deleted cards and goes on.
    if (!leaveToStudy(navigate, params, location.state)) navigate(`/deck/${deckId}`, { replace: true })
  }

  const createLabel = targets.length ? `${isNew ? 'צור' : 'שמור'} ${cardCount} כרטיסים` : 'סמנו מלבנים'
  const saveLabel = needsLabels && unlabeled > 0 ? `חסרות תוויות ל-${unlabeled} מלבנים` : createLabel

  const fileInput = (
    <input
      ref={fileRef}
      type="file"
      accept={ALLOWED_IMAGE_TYPES.join(',')}
      hidden
      onChange={(e) => {
        loadFile(e.target.files?.[0])
        e.target.value = ''
      }}
    />
  )

  const canvasEl = hasImage ? (
    <OcclusionCanvas
      src={src}
      width={dims?.w}
      height={dims?.h}
      masks={masks}
      selectedId={selected}
      onSelect={select}
      onChange={setMasks}
      numberOf={(m) => targetNo.get(m.id) ?? 0}
      rectClass={(m) => [m.cover ? 'occ-rect--cover' : m.group ? 'occ-rect--group' : '', m.id === groupFrom ? 'occ-rect--pick' : ''].join(' ')}
      tool={desktop ? 'draw' : tool}
      onGestureStart={checkpoint}
      maxMasks={MAX_MASKS}
      newMaskId={() => 'm' + newId().slice(0, 8)}
      caption={src ? undefined : stored.loading ? 'טוען תמונה…' : 'תמונה לדוגמה'}
    />
  ) : compressing ? (
    <div className="dropzone" style={{ minHeight: 260, justifyContent: 'center' }}>
      <Spinner label="מכווץ תמונה…" />
    </div>
  ) : (
    <button type="button" className="dropzone" style={{ minHeight: 260, justifyContent: 'center' }} onClick={() => fileRef.current?.click()}>
      <Icon name="image" size={32} />
      <div style={{ fontWeight: 600, color: 'var(--ink)' }}>בחירת תמונה</div>
      <div className="faint" style={{ fontSize: 13.5 }}>
        התוויות שבתמונה יזוהו ויכוסו אוטומטית
        {!touch && (
          <>
            {' '}
            · או הדבקה <Kbd>Ctrl+V</Kbd>
          </>
        )}
      </div>
    </button>
  )

  const pasteButton = canReadClipboard && (
    <Button icon="paste" onClick={pasteFromClipboard} style={{ fontSize: 14 }}>
      הדבקת תמונה
    </Button>
  )

  /** Image actions: detect again, replace. */
  const imageActions = hasImage && (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      <Button size="sm" icon="search" disabled={!src || !!ocr} onClick={() => detect()}>
        זיהוי טקסט
      </Button>
      <Button size="sm" variant="ghost" icon="image" onClick={() => fileRef.current?.click()}>
        החלפת תמונה
      </Button>
    </div>
  )

  const canvas = (
    <>
      {canvasEl}
      {imageError && <div style={{ color: 'var(--again)', fontSize: 14 }}>{imageError}</div>}
      {notice && <div className="muted" style={{ fontSize: 14 }}>{notice}</div>}
      {masks.length >= MAX_MASKS && (
        <div style={{ color: 'var(--again)', fontSize: 14 }}>
          {tooMany ? `יותר מ-${MAX_MASKS} מלבנים. מחקו ${masks.length - MAX_MASKS} כדי לשמור.` : `הגעתם למקסימום של ${MAX_MASKS} מלבנים לתמונה.`}
        </div>
      )}
    </>
  )

  const rectList = masks.length > 0 && (
    <div className="list" ref={listRef} style={{ borderRadius: 12 }}>
      {masks.map((m, i) => (
        <div
          key={m.id}
          className="list__row"
          style={{ padding: '7px 10px', gap: 10, background: m.id === selected ? 'var(--accent-soft)' : undefined }}
          onClick={() => select(m.id)}
        >
          <span className={`occ-num ${m.cover ? 'occ-num--cover' : ''}`}>{m.cover ? '—' : (targetNo.get(m.id) ?? i + 1)}</span>
          <input
            className="input"
            data-mask={m.id}
            dir="auto"
            enterKeyHint="next"
            autoComplete="off"
            style={{ minHeight: 44, border: 'none', background: 'transparent', padding: '0 4px', fontSize: 16 }}
            value={m.label}
            maxLength={MAX_LABEL}
            placeholder={m.cover ? 'רק מסתיר, בלי שאלה' : needsLabels ? (m.group ? 'תווית (אחת לקבוצה מספיקה)' : 'מה מוסתר כאן?') : 'תווית (לא חובה)'}
            onFocus={() => setSelected(m.id)}
            onBlur={endLabel}
            onChange={(e) => setLabel(m.id, e.target.value)}
          />
          {m.cover ? <span className="occ-group-tag">הסתרה</span> : m.group && <span className="occ-group-tag">קבוצה</span>}
          <IconButton icon="close" label="מחיקת מלבן" onClick={() => removeMask(m.id)} />
        </div>
      ))}
    </div>
  )

  /** The selected box: quick actions (one question for several boxes, hide only), then its extras folded away. */
  const details = selectedMask && (
    <div className="stack" style={{ gap: 8 }} key={selectedMask.id}>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <Button
          size="sm"
          variant={groupFrom ? 'primary' : 'secondary'}
          onClick={() => setGroupFrom(groupFrom ? null : selectedMask.id)}
          disabled={masks.length < 2}
        >
          {groupFrom ? 'ביטול' : selectedMask.group ? 'הוספת מלבן לשאלה' : 'שאלה אחת לכמה מלבנים'}
        </Button>
        {selectedMask.group && (
          <Button size="sm" variant="ghost" onClick={() => leaveGroup(selectedMask.id)}>
            הפרדה לשאלה נפרדת
          </Button>
        )}
        <Button size="sm" variant={selectedMask.cover ? 'primary' : 'secondary'} aria-pressed={!!selectedMask.cover} onClick={() => toggleCover(selectedMask.id)}>
          {selectedMask.cover ? '✓ רק הסתרה' : 'רק הסתרה, בלי שאלה'}
        </Button>
      </div>
      {groupFrom && (
        <div className="faint" style={{ fontSize: 13 }}>
          הקישו על מלבן נוסף: שניהם יוסתרו וייחשפו יחד, בכרטיס אחד (למשל תווית שנחתכה לשתי שורות, או אותו מבנה בשני צדדים).
        </div>
      )}
      {selectedMask.cover && (
        <div className="faint" style={{ fontSize: 13 }}>
          המלבן מסתיר טקסט שלא שואלים עליו (או שמסגיר את התשובה). הוא מוסתר בכל הכרטיסים של התמונה.
        </div>
      )}
      {!selectedMask.cover && (
        <details className="occ-fold">
          <summary>
            רמז והערה למלבן <span className="num">{targetNo.get(selectedMask.id)}</span>
          </summary>
          <div className="stack" style={{ gap: 10, paddingTop: 10 }}>
            <Field label="רמז במלבן">
              <input
                className="input"
                dir="auto"
                enterKeyHint="done"
                autoComplete="off"
                maxLength={MAX_HINT}
                placeholder="למשל: שריר, עצב, עורק"
                value={selectedMask.hint ?? ''}
                onBlur={endLabel}
                onChange={(e) => setDetail(selectedMask.id, { hint: e.target.value })}
              />
            </Field>
            <Field label="הערה בצד התשובה">
              <textarea
                className="input"
                dir="auto"
                rows={2}
                maxLength={MAX_MASK_NOTE}
                placeholder="תפקיד, עצבוב, דרך לזכור…"
                value={selectedMask.note ?? ''}
                onBlur={endLabel}
                onChange={(e) => setDetail(selectedMask.id, { note: e.target.value })}
              />
            </Field>
          </div>
        </details>
      )}
    </div>
  )

  /** Everything that rarely changes, folded into one section. */
  const settings = (
    <details className="occ-fold">
      <summary>
        הגדרות <span className="faint">· {mode === 'hideAll' ? 'הסתר הכל' : 'הסתר אחד'}{locate ? ' · איפה…?' : ''}{typeAnswer ? ' · הקלדה' : ''}</span>
      </summary>
      <div className="stack" style={{ gap: 14, paddingTop: 12 }}>
        <Field label="מה מוסתר בשאלה">
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'hideAll', label: 'כל המלבנים' },
              { value: 'hideOne', label: 'רק הנשאל' },
            ]}
          />
        </Field>
        <Field label="מה מופיע בתשובה">
          <Segmented
            value={revealStyle}
            onChange={setRevealStyle}
            options={[
              { value: 'label', label: 'הטקסט שכתבתי' },
              { value: 'image', label: 'התמונה המקורית' },
            ]}
          />
        </Field>
        <div className="stack" style={{ gap: 6 }}>
          <Checkbox checked={locate} onChange={setLocate}>
            גם כרטיסי "איפה…?": מקישים על המקום בתמונה
          </Checkbox>
          <Checkbox checked={typeAnswer} onChange={setTypeAnswer}>
            הקלדת התשובה לפני החשיפה
          </Checkbox>
        </div>
        <Field label="שאלה מעל התמונה">
          <input className="input" dir="auto" enterKeyHint="done" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <Field label="הסבר לכל התמונה, בצד התשובה">
          <textarea className="input" dir="auto" rows={3} maxLength={MAX_EXTRA} value={extra} onChange={(e) => setExtra(e.target.value)} />
        </Field>
        {!isNew && siblings.length > 0 && (
          <Button variant="ghost" icon="trash" onClick={remove} style={{ color: 'var(--again)', alignSelf: 'flex-start' }}>
            מחיקת התמונה וכל הכרטיסים שלה
          </Button>
        )}
      </div>
    </details>
  )

  const tagSuggestions = orderTags(cards, recentTags(deckId))
  const tagsField = (
    <Field label="תגיות">
      <TagInput tags={tags} onChange={setTags} suggestions={tagSuggestions} />
    </Field>
  )

  return (
    <div className="stack" style={{ minHeight: '100dvh' }}>
      {fileInput}
      {ocrOverlay}

      {/* ─────────── Mobile ─────────── */}
      {!desktop && (
        <div className="stack" style={{ flex: 1 }}>
          <div className="topbar">
            <IconButton icon="back" label="חזרה" onClick={back} />
            <div className="topbar__title">{replacing ? 'המרה לכרטיס תמונה' : 'הסתרת תמונה'}</div>
            <span style={{ width: 44 }} />
          </div>
          <div className="stack" style={{ gap: 12, padding: '4px 16px 16px' }}>
            {hasImage && (
              <div className="row occ-tools" style={{ gap: 6 }}>
                <Segmented
                  className="spacer"
                  value={tool}
                  onChange={setTool}
                  label="כלי"
                  options={[
                    { value: 'draw', label: <><Icon name="rect" size={16} /> ציור</> },
                    { value: 'pan', label: <><Icon name="hand" size={16} /> גלילה</> },
                  ]}
                />
                <IconButton icon="undo" label="ביטול פעולה אחרונה" onClick={undo} disabled={!undoCount} />
                <IconButton icon="trash" label="מחיקת המלבן המסומן" onClick={() => removeMask(selected)} disabled={!selected} />
              </div>
            )}
            {canvas}
            {hasImage && (
              <div className="faint" style={{ fontSize: 13 }}>
                {tool === 'draw' ? 'גררו על התמונה כדי לסמן מלבן. שתי אצבעות: זום.' : 'גלילה רגילה של הדף. שתי אצבעות: זום.'}
              </div>
            )}
            {!hasImage && !compressing && pasteButton}
            {imageActions}
            {selectedMask && (
              <div className="occ-inline-label">
                <span className={`occ-num ${selectedMask.cover ? 'occ-num--cover' : ''}`}>{selectedMask.cover ? '—' : targetNo.get(selectedMask.id)}</span>
                <input
                  className="input"
                  dir="auto"
                  enterKeyHint="done"
                  autoComplete="off"
                  value={selectedMask.label}
                  maxLength={MAX_LABEL}
                  placeholder={selectedMask.cover ? 'רק מסתיר, בלי שאלה' : needsLabels ? 'מה מוסתר כאן?' : 'תווית (לא חובה)'}
                  onBlur={endLabel}
                  onChange={(e) => setLabel(selectedMask.id, e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), setSelected(null))}
                />
              </div>
            )}
            {details}
            {rectList}
            {hasImage && tagsField}
            {hasImage && settings}
          </div>
          <div className="bottom-bar">
            <Button variant="primary" size="lg" block disabled={!valid || busy} onClick={save}>
              {saveLabel}
            </Button>
          </div>
        </div>
      )}

      {/* ─────────── Desktop ─────────── */}
      {desktop && (
        <div className="stack" style={{ flex: 1, minHeight: 0, height: '100dvh' }}>
          <div className="editor-head">
            <div className="row" style={{ gap: 12 }}>
              <button type="button" className="icon-btn" aria-label="חזרה" onClick={back}>
                <Icon name="back" size={20} />
              </button>
              <span style={{ fontSize: 17, fontWeight: 600 }}>{replacing ? 'המרה לכרטיס תמונה' : isNew ? 'כרטיס תמונה חדש' : 'עריכת כרטיס תמונה'}</span>
              <span className="faint" style={{ fontSize: 14 }}>
                <bdi>{deck?.name}</bdi>
              </span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <Button variant="ghost" size="sm" style={{ height: 38 }} onClick={back}>
                ביטול
              </Button>
              <Button variant="primary" size="sm" style={{ height: 38, padding: '0 18px' }} disabled={!valid || busy} onClick={save}>
                {saveLabel}
              </Button>
            </div>
          </div>
          <div className="row" style={{ flex: 1, minHeight: 0, alignItems: 'stretch' }}>
            <div className="stack" style={{ flex: 1, padding: '18px 24px', gap: 12, minWidth: 0, overflowY: 'auto' }}>
              {hasImage && (
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {imageActions}
                  <Button size="sm" variant="ghost" icon="undo" disabled={!undoCount} onClick={undo}>
                    ביטול פעולה
                  </Button>
                  <span className="faint" style={{ marginInlineStart: 'auto', fontSize: 13 }}>
                    גררו על התמונה כדי לסמן מלבן · Delete מוחק · Ctrl+גלגלת לזום
                  </span>
                </div>
              )}
              {canvas}
            </div>
            <aside
              className="stack"
              style={{ width: 340, flex: 'none', borderInlineStart: '1px solid var(--line)', background: 'var(--surface)', padding: 20, gap: 14, overflowY: 'auto' }}
            >
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
                <span style={{ fontSize: 14, fontWeight: 600 }}>מלבנים</span>
                {masks.length > 0 && (
                  <span className="faint" style={{ fontSize: 13 }}>
                    {cardCount} כרטיסים
                  </span>
                )}
              </div>
              {rectList || (
                <div className="faint" style={{ fontSize: 13.5 }}>
                  {hasImage ? 'גררו על התמונה כדי לסמן מלבן, או "זיהוי טקסט".' : 'בחרו או הדביקו תמונה.'}
                </div>
              )}
              {details}
              {tagsField}
              {settings}
            </aside>
          </div>
        </div>
      )}
    </div>
  )
}
