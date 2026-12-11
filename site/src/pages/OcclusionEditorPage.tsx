import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Icon } from '../components/Icon'
import { OcclusionCanvas, type CanvasTool } from '../components/OcclusionCanvas'
import { OcrReview, type ReviewDraft } from '../components/OcrReview'
import { Button, Checkbox, Field, IconButton, Spinner, Kbd, ModeCard, ProgressBar, Segmented, TagInput } from '../components/ui'
import { applyDeletion, applyNotePlan, deleteImages, newId, saveImage, useCards, useDeck, useDecks, useImage } from '../data/store'
import { ALLOWED_IMAGE_TYPES, compressImageSet, dataUrlBytes, dataUrlToBlob, type CompressedImage } from '../lib/image'
import { overlapRatio } from '../lib/ocr/labels'
import { finalMasks, masksFromDetected } from '../lib/ocr/review'
import { planCardDeletion, planOcclusionNote } from '../lib/notes'
import { DEFAULT_PROMPT, targetsOf } from '../lib/occlusion'
import { MAX_EXTRA, MAX_HINT, MAX_LABEL, MAX_MASK_NOTE, MAX_MASKS, type Mask, type OcclusionMode, type RevealStyle } from '../lib/types'
import { useIsDesktop, useMedia } from '../lib/useMedia'
import { goBack, returnPath } from '../lib/nav'

/**
 * Image occlusion editor. A picked / pasted image is compressed in the browser
 * (WebP, ≤1400 px, ~300 KB) and saved to users/{uid}/images when the cards are
 * saved. Masks are stored on each card in relative (0–1) coordinates.
 */
/** A group left with one box is no group. */
function soloGroups(masks: Mask[]): Mask[] {
  const count = new Map<string, number>()
  for (const m of masks) if (m.group) count.set(m.group, (count.get(m.group) ?? 0) + 1)
  return masks.map((m) => (m.group && count.get(m.group)! < 2 ? { ...m, group: undefined } : m))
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
  const desktop = useIsDesktop()
  const touch = useMedia('(pointer: coarse)')
  const { deck } = useDeck(deckId)
  const { cards, notes } = useCards(deckId)

  const isNew = !routeNoteId || routeNoteId === 'new'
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
  const [masks, setMasks] = useState<Mask[]>(first?.masks ?? [])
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
  const [tags, setTags] = useState<string[]>(first?.tags ?? [])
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
      return soloGroups(ms.map((m) => (m.id === fromId || m.id === toId ? { ...m, group } : m)))
    })
    setGroupFrom(null)
    setSelected(toId)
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

  const loadFile = async (file: File | null | undefined) => {
    if (!file) return
    setCompressing(true)
    setImageError(null)
    try {
      const set = await compressImageSet(file)
      setPending(set.image)
      setPendingHires(set.hires)
      setPendingOriginal(file)
    } catch (e) {
      setImageError(e instanceof Error ? e.message : 'לא הצלחתי לקרוא את התמונה')
    } finally {
      setCompressing(false)
    }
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
  }, [])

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

  /** OCR the image (the original file when there is one) and review the boxes before adding them. */
  const detect = async () => {
    const blob = pendingOriginal ?? (src ? dataUrlToBlob(src) : null)
    if (!blob) return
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
      const fresh = det.labels.filter((d) => !masks.some((m) => overlapRatio(m, d) > 0.5))
      setOcr({ phase: 'review', draft: { masks: masksFromDetected(fresh, () => 'm' + newId().slice(0, 8)), mode, tags } })
    } catch (e) {
      console.error('OCR failed', e)
      setOcr(null)
      setImageError(navigator.onLine ? 'הזיהוי האוטומטי נכשל.' : 'אין חיבור, ומנוע הזיהוי עוד לא נשמר במכשיר.')
    }
  }

  const addDetected = (draft: ReviewDraft) => {
    const add = finalMasks(draft.masks)
    if (add.length) {
      checkpoint()
      setMasks((ms) => [...ms, ...add].slice(0, MAX_MASKS))
    }
    setOcr(null)
  }

  const detectButton = (label = 'זיהוי תוויות אוטומטי') => (
    <Button size="sm" icon="search" style={{ height: desktop ? 36 : 44 }} disabled={!src || !!ocr} onClick={detect}>
      {label}
    </Button>
  )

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
  const valid = hasImage && masks.length > 0 && !tooMany && (!needsLabels || unlabeled === 0)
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
            if (m.group) out.group = m.group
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
    navigate(returnPath(params) ?? `/deck/${deckId}`, { replace: !!returnPath(params) })
  }

  const back = () => goBack(navigate, `/deck/${deckId}`)

  const remove = async () => {
    if (!confirm(`למחוק את התמונה ואת כל ${siblings.length} הכרטיסים שלה?`)) return
    await applyDeletion(deckId, planCardDeletion(siblings, cards, new Set(notes.map((n) => n.id))))
    navigate(`/deck/${deckId}`, { replace: true })
  }

  const createLabel = masks.length ? `${isNew ? 'צור' : 'שמור'} ${cardCount} כרטיסים` : 'צייר מלבנים'

  const fileInput = (
    <input ref={fileRef} type="file" accept={ALLOWED_IMAGE_TYPES.join(',')} hidden onChange={(e) => loadFile(e.target.files?.[0])} />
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
      rectClass={(m) => [m.group ? 'occ-rect--group' : '', m.id === groupFrom ? 'occ-rect--pick' : ''].join(' ')}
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
      {!touch && (
        <div className="faint" style={{ fontSize: 13.5 }}>
          או הדבקה מהלוח <Kbd>Ctrl+V</Kbd>
        </div>
      )}
    </button>
  )

  const pasteButton = canReadClipboard && (
    <Button icon="paste" onClick={pasteFromClipboard} style={{ fontSize: 14, flex: '1 0 auto' }}>
      הדבקת תמונה
    </Button>
  )

  const canvas = (
    <>
      {canvasEl}
      {imageError && <div style={{ color: 'var(--again)', fontSize: 14 }}>{imageError}</div>}
      {masks.length >= MAX_MASKS && (
        <div style={{ color: 'var(--again)', fontSize: 14 }}>
          {tooMany ? `יותר מ-${MAX_MASKS} מלבנים. מחקו ${masks.length - MAX_MASKS} כדי לשמור.` : `הגעתם למקסימום של ${MAX_MASKS} מלבנים לתמונה.`}
        </div>
      )}
      {pending && (
        <div className="faint" style={{ fontSize: 12.5 }}>
          <span className="num">
            {pending.width}×{pending.height} · {Math.round(dataUrlBytes(pending.data) / 1024)} KB
          </span>{' '}
          אחרי דחיסה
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
          <span className="occ-num">{targetNo.get(m.id) ?? i + 1}</span>
          <input
            className="input"
            data-mask={m.id}
            dir="auto"
            enterKeyHint="next"
            autoComplete="off"
            style={{ minHeight: 44, border: 'none', background: 'transparent', padding: '0 4px', fontSize: 16 }}
            value={m.label}
            maxLength={MAX_LABEL}
            placeholder={needsLabels ? (m.group ? 'תווית (אחת לקבוצה מספיקה)' : 'מה מוסתר כאן?') : 'תווית (לא חובה)'}
            onFocus={() => setSelected(m.id)}
            onBlur={endLabel}
            onChange={(e) => setLabel(m.id, e.target.value)}
          />
          {m.group && <span className="occ-group-tag">קבוצה</span>}
          <IconButton icon="close" label="מחיקת מלבן" onClick={() => removeMask(m.id)} />
        </div>
      ))}
    </div>
  )

  const revealPicker = (
    <div className="stack" style={{ gap: 8 }} role="radiogroup">
      <div style={{ fontSize: 14, fontWeight: 600 }}>מה מופיע בצד התשובה</div>
      <ModeCard
        checked={revealStyle === 'label'}
        onSelect={() => setRevealStyle('label')}
        title="הטקסט שכתבתי"
        desc="המלבן מתחלף בתווית שהקלדתי"
      />
      <ModeCard
        checked={revealStyle === 'image'}
        onSelect={() => setRevealStyle('image')}
        title="התמונה המקורית"
        desc="המלבן נעלם וחושף את מה שכתוב בתמונה. תוויות לא חובה."
      />
    </div>
  )

  const modePicker = (
    <div className="stack" style={{ gap: 8 }} role="radiogroup">
      <div style={{ fontSize: 14, fontWeight: 600 }}>מצב לימוד</div>
      <ModeCard checked={mode === 'hideOne'} onSelect={() => setMode('hideOne')} title="הסתר אחד" desc="רק המלבן הנשאל מוסתר, שאר התוויות גלויות" />
      <ModeCard checked={mode === 'hideAll'} onSelect={() => setMode('hideAll')} title="הסתר הכל, חשוף אחד" desc="כל המלבנים מוסתרים, הנשאל מודגש" />
    </div>
  )

  /** The selected box: hint, note, group. */
  const details = selectedMask && (
    <div className="stack occ-details">
      <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>
          מלבן <span className="num">{targetNo.get(selectedMask.id)}</span>
          {selectedMask.group && <span className="faint"> · בקבוצה עם {masks.filter((m) => m.group === selectedMask.group).length - 1} נוספים</span>}
        </span>
        <div className="row" style={{ gap: 6 }}>
          {selectedMask.group && (
            <Button size="sm" variant="ghost" onClick={() => leaveGroup(selectedMask.id)}>
              הוצאה מהקבוצה
            </Button>
          )}
          <Button size="sm" variant={groupFrom ? 'primary' : 'secondary'} onClick={() => setGroupFrom(groupFrom ? null : selectedMask.id)} disabled={masks.length < 2}>
            {groupFrom ? 'ביטול קיבוץ' : 'קיבוץ עם מלבן אחר'}
          </Button>
        </div>
      </div>
      {groupFrom && <div className="faint" style={{ fontSize: 13 }}>הקישו על מלבן נוסף בתמונה כדי לשאול על שניהם בכרטיס אחד (למשל אותו מבנה בשני צדדים).</div>}
      <Field label="רמז במלבן (לא חובה)">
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
      <Field label="הערה בצד התשובה (לא חובה)">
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
  )

  const options = (
    <div className="stack" style={{ gap: 6 }}>
      <Checkbox checked={locate} onChange={setLocate}>
        גם כרטיסי "איפה…?": מקישים על המקום בתמונה
      </Checkbox>
      <Checkbox checked={typeAnswer} onChange={setTypeAnswer}>
        הקלדת התשובה לפני החשיפה
      </Checkbox>
    </div>
  )

  const meta = (
    <>
      <Field label="שאלה מעל התמונה">
        <input className="input" dir="auto" enterKeyHint="done" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </Field>
      <Field label="הסבר לכל התמונה, בצד התשובה (לא חובה)">
        <textarea className="input" dir="auto" rows={3} maxLength={MAX_EXTRA} value={extra} onChange={(e) => setExtra(e.target.value)} />
      </Field>
      <Field label="תגיות">
        <TagInput tags={tags} onChange={setTags} />
      </Field>
    </>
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
          <div className="topbar__title">הסתרת תמונה</div>
          <button type="button" className="topbar__action" onClick={save} disabled={!valid || busy} style={!valid ? { color: 'var(--ink3)' } : undefined}>
            שמירה
          </button>
        </div>
        <div className="stack" style={{ gap: 12, padding: '4px 16px 16px' }}>
          <Segmented
            value={mode}
            onChange={setMode}
            options={[
              { value: 'hideOne', label: 'הסתר אחד' },
              { value: 'hideAll', label: 'הסתר הכל, חשוף אחד' },
            ]}
          />
          <div className="stack" style={{ gap: 6 }}>
            <span className="field__label">בצד התשובה</span>
            <Segmented
              value={revealStyle}
              onChange={setRevealStyle}
              options={[
                { value: 'label', label: 'הטקסט שכתבתי' },
                { value: 'image', label: 'התמונה המקורית' },
              ]}
            />
          </div>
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
              {tool === 'draw' ? 'גררו על התמונה כדי לצייר מלבן. שתי אצבעות: זום והזזה.' : 'גלילה רגילה של הדף. שתי אצבעות: זום והזזה.'}
            </div>
          )}
          {selectedMask && (
            <div className="occ-inline-label">
              <span className="occ-num">{masks.indexOf(selectedMask) + 1}</span>
              <input
                className="input"
                dir="auto"
                enterKeyHint="done"
                autoComplete="off"
                value={selectedMask.label}
                maxLength={MAX_LABEL}
                placeholder={needsLabels ? 'מה מוסתר כאן?' : 'תווית (לא חובה)'}
                onBlur={endLabel}
                onChange={(e) => setLabel(selectedMask.id, e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), setSelected(null))}
              />
            </div>
          )}
          {details}
          {hasImage && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {detectButton()}
              <Button className="spacer" icon="image" onClick={() => fileRef.current?.click()} style={{ fontSize: 14 }}>
                החלפת תמונה
              </Button>
              {pasteButton}
            </div>
          )}
          {!hasImage && !compressing && pasteButton}
          {rectList}
          {options}
          {meta}
          {!isNew && siblings.length > 0 && (
            <Button variant="ghost" icon="trash" onClick={remove} style={{ color: 'var(--again)', alignSelf: 'flex-start' }}>
              מחיקת התמונה וכל הכרטיסים שלה
            </Button>
          )}
        </div>
        <div className="bottom-bar">
          <Button variant="primary" size="lg" block disabled={!valid || busy} onClick={save}>
            {needsLabels && unlabeled > 0 ? `חסרות תוויות ל-${unlabeled} מלבנים` : createLabel}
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
            <span style={{ fontSize: 17, fontWeight: 600 }}>{isNew ? 'כרטיס הסתרת תמונה חדש' : 'עריכת הסתרת תמונה'}</span>
            <span className="faint" style={{ fontSize: 14 }}>
              <bdi>{deck?.name}</bdi>
            </span>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Button variant="ghost" size="sm" style={{ height: 38 }} onClick={back}>
              ביטול
            </Button>
            <Button variant="primary" size="sm" style={{ height: 38, padding: '0 18px' }} disabled={!valid || busy} onClick={save}>
              {createLabel}
            </Button>
          </div>
        </div>
        <div className="row" style={{ flex: 1, minHeight: 0, alignItems: 'stretch' }}>
          <div className="stack" style={{ flex: 1, padding: '18px 24px', gap: 14, minWidth: 0, overflowY: 'auto' }}>
            <div className="row" style={{ gap: 8 }}>
              <span className="btn btn--soft btn--sm" style={{ height: 36 }}>
                <Icon name="rect" size={16} /> מלבן
              </span>
              <Button size="sm" icon="upload" style={{ height: 36 }} onClick={() => fileRef.current?.click()}>
                העלאת תמונה
              </Button>
              <span className="btn btn--secondary btn--sm" style={{ height: 36 }}>
                הדבקה <Kbd>Ctrl+V</Kbd>
              </span>
              {hasImage && detectButton()}
              <Button size="sm" variant="ghost" style={{ height: 36 }} disabled={!selected} onClick={() => removeMask(selected)}>
                מחיקת מלבן
              </Button>
              <Button size="sm" variant="ghost" icon="undo" style={{ height: 36 }} disabled={!undoCount} onClick={undo}>
                ביטול
              </Button>
              <span className="faint" style={{ marginInlineStart: 'auto', fontSize: 13 }}>
                גרור על התמונה כדי לצייר מלבן · Ctrl+גלגלת לזום
              </span>
            </div>
            {canvas}
          </div>
          <aside
            className="stack"
            style={{ width: 340, flex: 'none', borderInlineStart: '1px solid var(--line)', background: 'var(--surface)', padding: 20, gap: 16, overflowY: 'auto' }}
          >
            {modePicker}
            {revealPicker}
            {options}
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>מלבנים</span>
              <span className="faint" style={{ fontSize: 13 }}>
                {masks.length} · כרטיס לכל מלבן או קבוצה
              </span>
            </div>
            {rectList || (
              <div className="faint" style={{ fontSize: 13.5 }}>
                עדיין אין מלבנים.
              </div>
            )}
            {details}
            {meta}
            {!isNew && siblings.length > 0 && (
              <Button variant="ghost" icon="trash" onClick={remove} style={{ color: 'var(--again)', alignSelf: 'flex-start' }}>
                מחיקת התמונה וכל הכרטיסים שלה
              </Button>
            )}
          </aside>
        </div>
      </div>
      )}
    </div>
  )
}
