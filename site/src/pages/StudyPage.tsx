import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CardFace, ProblemPrompt, ProblemSteps, type ImageStudy } from '../components/CardFace'
import { cardEditPath } from '../components/CardRow'
import { Icon } from '../components/Icon'
import { RatingButtons } from '../components/RatingButtons'
import { Button, EmptyState, IconButton, Kbd, Sheet, Spinner, useToast } from '../components/ui'
import promptText from '../../docs/claude-import-prompt.md?raw'
import {
  applyDeletion,
  deleteImages,
  logReview,
  prefetchImages,
  restoreDeleted,
  storedDeckData,
  updateCard,
  updateDeck,
  useCards,
  useDeck,
} from '../data/store'
import { planCardDeletion } from '../lib/notes'
import { suggestImageRating, targetMasks, type ImageAttempt } from '../lib/occlusion'
import {
  applyRating,
  dropCard,
  isRoundComplete,
  nextCard,
  nextVariant,
  planSession,
  plannedLeft,
  repeatsLeft,
  rateCurrent,
  startSession,
  type SchedCard,
  type SessionPlan,
  type SessionState,
} from '../lib/scheduler'
import { isLeech, type Card, type CardProgress, type Deck, type Rating, type SessionSize, type StudyMode } from '../lib/types'
import { getGlobalAnswerMs, setGlobalAnswerMs, useQuitSummaryPref, useSlowGoodPref, useSwipePref } from '../lib/prefs'
import { answerItems, judgeTime, nextGlobal, seedGlobal } from '../lib/answerTime'
import { splitPrompt } from '../lib/splitPrompt'
import { STUDY } from '../lib/studyConfig'
import { useSwipe } from '../lib/useSwipe'

const MODE_LABEL: Record<StudyMode, string> = { continue: 'המשך סבב', weak: 'רק חלשים', all: 'עבור על הכל' }
const RATING_KEYS: Rating[] = ['again', 'hard', 'good', 'easy']
/** How long "ביטול" is offered after deleting a card during a session. */
const UNDO_MS = 6000

export interface SessionSummary {
  deckId: string
  mode: StudyMode
  size: SessionSize
  /** Category (tag) the session was limited to, if any. */
  tag: string | null
  cards: number
  ratings: Record<Rating, number>
  minutes: number
  /** Round the session belonged to. */
  round: number
  /** Cards newly marked as seen in that round during this session. */
  newlySeen: number
  roundCompleted: boolean
  /** Left before the end: planned cards and repeats that were still to come. */
  early?: { plannedLeft: number; repeatsLeft: number }
}

/** A session parked in sessionStorage while one of its cards is being edited ("ערוך עכשיו"). */
interface Parked {
  key: string
  plan: SessionPlan
  session: SessionState
  startedAt: number
  newlySeen: number
  /** Image boxes already asked this session (hide-one cards keep them covered). */
  asked?: Record<string, string[]>
}
const PARK_KEY = 'kartisiyot.parkedSession'

function park(p: Parked) {
  try {
    sessionStorage.setItem(PARK_KEY, JSON.stringify(p))
  } catch {
    /* ignore: the session just won't resume */
  }
}

/** The parked session for `key`, if any (cleared by clearParked once mounted — StrictMode reads twice). */
function unpark(key: string): Parked | null {
  try {
    const raw = sessionStorage.getItem(PARK_KEY)
    const p = raw ? (JSON.parse(raw) as Parked) : null
    return p && p.key === key && p.session && p.plan ? p : null
  } catch {
    return null
  }
}

function clearParked() {
  try {
    sessionStorage.removeItem(PARK_KEY)
  } catch {
    /* ignore */
  }
}

/** The app isn't in front: another app or tab, a locked screen, or another window focused. */
function isAway(): boolean {
  return document.visibilityState === 'hidden' || !document.hasFocus()
}

/** Rough length of what has to be read before answering (for the slow-answer threshold). */
function questionLength(c: Card): number {
  return (c.type === 'cloze' ? (c.text ?? '') : (c.front ?? c.prompt ?? '')).length
}

function parseParams(params: URLSearchParams): { mode: StudyMode; size: SessionSize; tag: string | null } {
  const m = params.get('mode')
  const mode: StudyMode = m === 'weak' || m === 'all' ? m : 'continue'
  const s = params.get('size')
  const size: SessionSize = s === 'all' ? 'all' : s === '20' || s === '100' ? (Number(s) as SessionSize) : 50
  return { mode, size, tag: params.get('tag') || null }
}

/** Loads deck + cards, then mounts the session once (the queue is planned a single time). */
export function StudyPage() {
  const { deckId = '' } = useParams()
  const [params] = useSearchParams()
  const location = useLocation()
  const { deck, loading: deckLoading } = useDeck(deckId)
  const { cards, notes, loading } = useCards(deckId)
  const { mode, size, tag } = parseParams(params)

  if (loading || deckLoading) {
    return (
      <div className="study">
        <Spinner label="מכין סשן…" />
      </div>
    )
  }
  if (!deck) {
    return (
      <div className="study">
        <EmptyState title="החפיסה לא נמצאה">
          <Button to="/" variant="primary">
            חזרה לחפיסות
          </Button>
        </EmptyState>
      </div>
    )
  }
  const parkKey = `${deckId}:${mode}:${size}:${tag ?? ''}`
  return (
    <Session
      key={`${parkKey}:${params.get('n') ?? ''}`}
      deck={deck}
      cards={cards}
      noteIds={new Set(notes.map((n) => n.id))}
      mode={mode}
      size={size}
      tag={tag}
      parkKey={parkKey}
      // Back from an editor opened mid-session: by history (state) or by the editor's return link (?resume=1).
      resume={params.get('resume') === '1' || (location.state as { resume?: boolean } | null)?.resume === true}
    />
  )
}

function Session({
  deck,
  cards,
  noteIds,
  mode,
  size,
  tag,
  parkKey,
  resume,
}: {
  deck: Deck
  cards: Card[]
  /** Ids of the deck's image note docs (older image notes have none). */
  noteIds: ReadonlySet<string>
  mode: StudyMode
  size: SessionSize
  tag: string | null
  parkKey: string
  resume: boolean
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const deckId = deck.id
  const [toast, showToast] = useToast()

  /** Progress written during this session (the listener may lag a tick behind). */
  const written = useRef(new Map<string, CardProgress & Partial<Pick<Card, 'lapsesSinceEdit' | 'lastAnswerMs'>>>())
  /** Cards deleted in this session (the listener may not have caught up yet). */
  const deleted = useRef(new Set<string>())
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  /** Card lookup with the latest progress; undefined = deleted. */
  const infoRef = useRef<(id: string) => SchedCard | undefined>(() => undefined)
  infoRef.current = (id) => {
    if (deleted.current.has(id)) return undefined
    const c = byId.get(id)
    return c && { ...c, ...written.current.get(id) }
  }
  const info = useCallback((id: string) => infoRef.current(id), [])

  // A session parked by "ערוך עכשיו" resumes where it was; otherwise plan once,
  // from the cards as they were when the session started.
  const [parked] = useState(() => (resume ? unpark(parkKey) : null))
  // Keyed on the parked session (fixed at mount), not on `resume`: editNow marks this history
  // entry as resumable just before leaving, and that must not wipe the session it just parked.
  useEffect(() => {
    if (parked) clearParked()
  }, [parked])
  const [plan] = useState(
    () =>
      parked?.plan ??
      planSession(tag ? cards.filter((c) => c.tags.includes(tag)) : cards, deck.roundNumber, mode, size, {
        partial: !!tag,
        examDate: deck.examDate,
        examTime: deck.examTime,
      }),
  )
  const [session, setSession] = useState<SessionState>(() => parked?.session ?? nextCard(startSession(plan), info, Date.now()))
  const [revealed, setRevealed] = useState(false)
  /** Half-way through the flip animation (question turning away). */
  const [flipping, setFlipping] = useState(false)
  const flipTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 'flip' after turning the card over, 'enter' when a new card appears. */
  const [entry, setEntry] = useState<'enter' | 'flip'>('enter')
  useEffect(() => () => {
    if (flipTimer.current) clearTimeout(flipTimer.current)
  }, [])
  const [stepsShown, setStepsShown] = useState(0)
  const [startedAt] = useState(() => parked?.startedAt ?? Date.now())
  const newlySeen = useRef(parked?.newlySeen ?? 0)
  const slowGoodAsHard = useSlowGoodPref()
  const quitSummary = useQuitSummaryPref()

  // Start a new round if the plan says so (once — guarded for StrictMode).
  const roundBumped = useRef(false)
  useEffect(() => {
    if (plan.startsNewRound && !parked && !roundBumped.current) {
      roundBumped.current = true
      updateDeck(deckId, { roundNumber: plan.round })
    }
  }, [plan, deckId, parked])

  // Download this session's images up front, so the session survives losing reception.
  useEffect(() => {
    const ids = new Set([...plan.ids, ...plan.priority, ...plan.reviews.slice(0, 30), ...plan.fresh.slice(0, 30)])
    prefetchImages(cards.filter((c) => ids.has(c.id)).map((c) => c.imageId))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan])

  const current = session.current && !deleted.current.has(session.current.id) ? byId.get(session.current.id) : undefined

  /* ── Image cards: what was typed / tapped, and boxes already asked this session ── */
  const [attempt, setAttempt] = useState<ImageAttempt>({})
  /** noteId → target keys shown this session (hide-one cards keep those boxes covered). */
  const [asked, setAsked] = useState<Record<string, string[]>>(() => parked?.asked ?? {})
  useEffect(() => {
    setAttempt({})
    const c = session.current ? byId.get(session.current.id) : undefined
    if (c?.type === 'image' && c.noteId && c.maskId) {
      const note = c.noteId
      const key = c.maskId
      setAsked((a) => (a[note]?.includes(key) ? a : { ...a, [note]: [...(a[note] ?? []), key] }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.shownCount])
  const covered = useMemo(() => {
    if (current?.type !== 'image' || !current.noteId) return undefined
    const keys = (asked[current.noteId] ?? []).filter((k) => k !== current.maskId)
    return new Set(keys.flatMap((k) => targetMasks(current.masks, k).map((m) => m.id)))
  }, [current, asked])
  const suggested = revealed && current ? suggestImageRating(current, attempt) : undefined
  // The card on screen was deleted (e.g. in another tab): move on.
  useEffect(() => {
    if (session.current && !byId.has(session.current.id)) setSession((s) => nextCard({ ...s, current: null }, info, Date.now()))
  }, [session, byId, info])
  const left = plannedLeft(session) + (session.current?.kind === 'planned' ? 1 : 0)
  const repeats = repeatsLeft(session)

  /**
   * Time from showing the card to "הצג תשובה" (response-time setting), counting only time with
   * the app in front: time in another app or tab, or with the screen locked, is left out.
   */
  const shownAt = useRef(Date.now())
  const answerMs = useRef<number | undefined>(undefined)
  /** Time away from the app while this card was on screen, and since when it's away now. */
  const awayMs = useRef(0)
  const awaySince = useRef<number | null>(null)
  useEffect(() => {
    shownAt.current = Date.now()
    answerMs.current = undefined
    awayMs.current = 0
    awaySince.current = isAway() ? Date.now() : null
  }, [session.shownCount])
  useEffect(() => {
    const update = () => {
      const now = Date.now()
      if (isAway()) awaySince.current ??= now
      else if (awaySince.current !== null) {
        awayMs.current += now - awaySince.current
        awaySince.current = null
      }
    }
    document.addEventListener('visibilitychange', update)
    window.addEventListener('blur', update)
    window.addEventListener('focus', update)
    window.addEventListener('pagehide', update)
    return () => {
      document.removeEventListener('visibilitychange', update)
      window.removeEventListener('blur', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('pagehide', update)
    }
  }, [])
  const markRevealed = () => {
    if (answerMs.current !== undefined) return
    const now = Date.now()
    const away = awayMs.current + (awaySince.current !== null ? now - awaySince.current : 0)
    answerMs.current = Math.max(0, now - shownAt.current - away)
  }

  // The average answer time over all cards (this device); first time: from this deck's cards.
  useEffect(() => {
    if (getGlobalAnswerMs() !== undefined) return
    const seed = seedGlobal(cards.filter((c) => c.type === 'basic' || c.type === 'cloze').map((c) => c.lastAnswerMs))
    if (seed !== undefined) setGlobalAnswerMs(seed)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const variantIndex = current?.variants?.length ? nextVariant(current.variants.length, current.lastVariant) : 0
  const variant = current?.type === 'problem' ? current.variants?.[variantIndex] : undefined
  const totalSteps = variant?.steps.length ?? 0

  const finish = useCallback(
    (final: SessionState, early = false) => {
      const merged = cards.map((c) => ({ ...c, ...written.current.get(c.id) }))
      const roundCompleted = isRoundComplete(merged, plan.round)
      if (roundCompleted && !(deck.lastRoundEndedAt && deck.lastRoundEndedAt > startedAt)) {
        updateDeck(deckId, { lastRoundEndedAt: Date.now() })
      }
      const summary: SessionSummary = {
        deckId,
        mode,
        size,
        tag,
        // Early exit: cards still waiting for a repeat were answered too.
        cards: early ? new Set([...final.done, ...final.pending.map((p) => p.id), ...final.againOpen]).size : final.done.length,
        ratings: final.ratings,
        minutes: Math.max(1, Math.round((Date.now() - startedAt) / 60000)),
        round: plan.round,
        newlySeen: newlySeen.current,
        roundCompleted,
        early: early ? { plannedLeft: plannedLeft(final) + (final.current?.kind === 'planned' ? 1 : 0), repeatsLeft: repeatsLeft(final) } : undefined,
      }
      navigate(`/deck/${deckId}/done`, { replace: true, state: summary })
    },
    [cards, plan.round, deck.lastRoundEndedAt, deckId, mode, size, tag, startedAt, navigate],
  )

  /** Animated flip: the visible face turns away, then the other side turns in. */
  const turnTo = useCallback(
    (side: boolean) => {
      if (flipping) return
      if (side) markRevealed()
      setEntry('flip')
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return setRevealed(side)
      setFlipping(true)
      flipTimer.current = setTimeout(() => {
        setFlipping(false)
        setRevealed(side)
      }, 150)
    },
    [flipping],
  )

  /* Swipe (setting): before the answer, either way reveals it; after: → "טוב", ← "שוב". */
  const swipeOn = useSwipePref()
  const swipeRef = useRef<(dir: 'left' | 'right') => void>(() => {})
  const swipe = useSwipe(swipeOn && !variant, (dir) => swipeRef.current(dir))

  /** Tap on the card: flip it over (both directions). Ignores text selection and links. */
  const onCardTap = (e: ReactMouseEvent) => {
    if (swipe.swiped.current) return
    if ((e.target as HTMLElement).closest('a, button, input, textarea')) return
    if (window.getSelection()?.toString()) return
    turnTo(!revealed)
  }

  const reveal = useCallback(() => {
    markRevealed()
    if (variant) {
      const next = Math.min(totalSteps, stepsShown + 1)
      setStepsShown(next)
      if (next >= totalSteps) setRevealed(true)
    } else turnTo(true)
  }, [variant, totalSteps, stepsShown, turnTo])

  // Bring each newly revealed problem step into view (it opens below the fold on phones).
  const stepsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!stepsShown) return
    const steps = stepsRef.current?.querySelectorAll('.step:not(.step--locked)')
    const last = steps?.[steps.length - 1]
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    last?.scrollIntoView({ block: 'nearest', behavior: smooth ? 'smooth' : 'auto' })
  }, [stepsShown])

  const revealAll = () => {
    markRevealed()
    setStepsShown(totalSteps)
    setRevealed(true)
  }

  const rate = useCallback(
    (r: Rating) => {
      if (!current) return
      const now = Date.now()
      const prev = info(current.id) ?? current
      // Before saving the new progress: the scheduler needs the mastery the card was shown with.
      const next = rateCurrent(session, r, info, now)
      if (prev.seenInRound < plan.round) newlySeen.current++
      const timing = {
        answerMs: answerMs.current,
        textLength: questionLength(current),
        items: answerItems(current),
        typicalMs: prev.lastAnswerMs,
        globalMs: getGlobalAnswerMs(),
      }
      const progress = applyRating(prev, r, plan.round, now, {
        ...timing,
        slowGoodAsHard,
        cardType: current.type,
        countLapse: session.current?.kind !== 'final',
      })
      // Basic and cloze answers (not "away" ones) feed the all-cards average.
      if ((current.type === 'basic' || current.type === 'cloze') && timing.answerMs !== undefined && judgeTime(timing).verdict !== 'away') {
        setGlobalAnswerMs(nextGlobal(timing.globalMs, timing.answerMs))
      }
      written.current.set(current.id, progress)

      const patch: Partial<Card> = { ...progress }
      if (current.type === 'problem') patch.lastVariant = variantIndex
      updateCard(deckId, current.id, patch)
      logReview({ cardId: current.id, deckId, rating: r, at: now })

      setRevealed(false)
      setEntry('enter')
      setStepsShown(0)
      setAttempt({})
      if (!next.current) finish(next)
      else setSession(next)
    },
    [current, plan.round, variantIndex, deckId, session, finish, info, slowGoodAsHard],
  )

  /* ── Deleting the card on screen (both sides) ── */
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [undo, setUndo] = useState<{ text: string; run: () => void } | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const siblings = current?.noteId ? cards.filter((c) => c.noteId === current.noteId && !deleted.current.has(c.id)) : []

  /**
   * Deletes the current card (or its whole note). The session moves on at once: the card isn't
   * counted as answered, isn't logged, and its repeats are dropped (scheduler dropCard). For a few
   * seconds "ביטול" puts the stored docs back as they were; images are deleted only after that.
   */
  const deleteCurrent = (whole: boolean) => {
    if (!current) return
    setDeleteOpen(false)
    const doomed = whole ? siblings : [current]
    const live = cards.filter((c) => !deleted.current.has(c.id))
    // A single image card takes its box with it (and the box's other-direction card), so saving
    // the image in the editor later doesn't bring it back.
    const del = planCardDeletion(doomed, live, noteIds, !whole && current.type === 'image')
    const stored = storedDeckData(deckId)
    const touched = new Set([...del.cards, ...del.cardMasks.map((c) => c.id)])
    const backup = {
      cards: stored.cards.filter((c) => touched.has(c.id)),
      notes: stored.notes.filter((n) => del.deleteNotes.includes(n.id) || del.notes.some((x) => x.id === n.id)),
    }
    void applyDeletion(deckId, del, { keepImages: true })

    del.cards.forEach((id) => deleted.current.add(id))
    const now = Date.now()
    const order = [...del.cards.filter((id) => id !== current.id), ...(del.cards.includes(current.id) ? [current.id] : [])]
    const next = order.reduce((s, id) => dropCard(s, { id, noteId: byId.get(id)?.noteId }, info, now), session)
    if (flipTimer.current) clearTimeout(flipTimer.current)
    setRevealed(false)
    setFlipping(false)
    setEntry('enter')
    setStepsShown(0)
    setAttempt({})

    if (undoTimer.current) clearTimeout(undoTimer.current)
    const images = del.images
    // Not cleared on unmount: leaving the screen just ends the undo window.
    undoTimer.current = setTimeout(() => {
      setUndo(null)
      deleteImages(images)
    }, UNDO_MS)
    setUndo({
      text: del.cards.length === 1 ? 'הכרטיס נמחק' : `נמחקו ${del.cards.length} כרטיסים`,
      run: () => {
        if (undoTimer.current) clearTimeout(undoTimer.current)
        setUndo(null)
        del.cards.forEach((id) => deleted.current.delete(id))
        void restoreDeleted(deckId, backup.cards, backup.notes)
        showToast('הכרטיס שוחזר (הוא יופיע בסשנים הבאים)')
      },
    })

    if (!next.current) finish(next)
    else setSession(next)
  }

  /**
   * Edit the card on screen ("עריכה" in the bar, E, or "ערוך עכשיו" on leeches): park the session,
   * open the editor, and come back to the same card after saving, cancelling or the back button.
   * This history entry is marked resumable first, so going back (in the app or the browser /
   * phone back button) resumes the session instead of planning a new one.
   */
  const editNow = useCallback(() => {
    if (!current) return
    park({ key: parkKey, plan, session, startedAt, newlySeen: newlySeen.current, asked })
    if (flipTimer.current) clearTimeout(flipTimer.current)
    const back = new URLSearchParams(location.search)
    back.set('resume', '1')
    navigate(`${location.pathname}${location.search}`, { replace: true, state: { resume: true } })
    navigate(`${cardEditPath(deckId, current)}?return=${encodeURIComponent(`${location.pathname}?${back}`)}`, { state: { fromStudy: true } })
  }, [current, parkKey, plan, session, startedAt, asked, location.pathname, location.search, navigate, deckId])

  const copySplitPrompt = async () => {
    if (!current) return
    try {
      await navigator.clipboard.writeText(splitPrompt(current, promptText))
      showToast('הפרומפט הועתק. הדבק אותו ב-Claude, ואת ה-JSON שיחזיר — בייבוא.')
    } catch {
      showToast('ההעתקה נכשלה')
    }
  }

  swipeRef.current = (dir) => {
    if (!revealed) turnTo(true)
    else rate(dir === 'right' ? 'good' : 'again')
  }

  const imageStudy: ImageStudy | undefined =
    current?.type === 'image' ? { covered: current.occlusionMode === 'hideOne' ? covered : undefined, attempt, setAttempt, submit: () => reveal() } : undefined

  /** Leaving before the end: the summary (setting, if anything was rated), else back to the deck. */
  const wantsSummary = quitSummary && session.answered > 0
  const quit = useCallback(() => {
    if (wantsSummary) finish(session, true)
    else navigate(`/deck/${deckId}`)
  }, [wantsSummary, finish, session, navigate, deckId])

  // Keyboard: Space/Enter reveal, 1–4 rate, Esc exit.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (deleteOpen) return // the sheet handles Esc itself
      if (e.code === 'KeyE' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
        // By key position, so it also works on a Hebrew layout (ק).
        e.preventDefault()
        editNow()
      } else if (e.key === 'Escape') quit()
      else if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault()
        reveal()
      } else if (revealed && ['1', '2', '3', '4'].includes(e.key)) {
        rate(RATING_KEYS[Number(e.key) - 1])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [revealed, reveal, rate, quit, deleteOpen, editNow])

  if (!current) {
    // Nothing to study (empty pool), or every remaining card was deleted.
    return (
      <div className="study">
        <div className="study__stage">
          <div className="panel">
            <EmptyState
              title={mode === 'weak' ? 'אין כרטיסים חלשים' : 'אין כרטיסים לסשן הזה'}
              text={mode === 'weak' ? 'כל הכרטיסים שכבר ראית ברמת שליטה 3 ומעלה.' : 'הוסף כרטיסים לחפיסה, או בחר מצב לימוד אחר.'}
            >
              <Button variant="primary" size="lg" to={`/deck/${deckId}`}>
                חזרה לחפיסה
              </Button>
            </EmptyState>
          </div>
        </div>
      </div>
    )
  }

  const wide = !!variant || current.type === 'image'

  return (
    <div className="study">
      <div className="study__bar">
        <Link
          to={`/deck/${deckId}`}
          className="icon-btn study__exit"
          aria-label="יציאה"
          onClick={(e) => {
            if (wantsSummary) {
              e.preventDefault()
              quit()
            }
          }}
        >
          <Icon name="close" size={20} />
          <span className="study__exit-label">יציאה</span>
        </Link>
        <div className="study__deck ellipsis">
          <bdi>{deck.name}</bdi>
          {tag && (
            <>
              {' '}
              · <bdi>{tag}</bdi>
            </>
          )}
          <span className="desktop-only" style={{ display: 'inline' }}>
            {' '}
            · {MODE_LABEL[mode]}
          </span>
        </div>
        <IconButton icon="pencil" label="עריכת הכרטיס" className="study__tool" onClick={editNow} />
        <IconButton icon="trash" label="מחיקת הכרטיס" className="study__tool" onClick={() => setDeleteOpen(true)} />
        <div className="study__left">
          נותרו <span className="num">{left}</span>
          {repeats > 0 && (
            <>
              {' '}
              + <span className="num">{repeats}</span> {repeats === 1 ? 'חזרה' : 'חזרות'}
            </>
          )}
        </div>
      </div>

      <div className={`study__body ${variant ? 'study__body--top' : ''}`}>
      <div className={`study__stage ${wide ? 'study__stage--wide' : ''}`}>
        {variant ? (
          <div className="problem-grid" ref={stepsRef}>
            <ProblemPrompt card={current} variant={variant} variantIndex={variantIndex} />
            {stepsShown > 0 && <ProblemSteps variant={variant} shown={stepsShown} />}
          </div>
        ) : (
          <div
            className={`flip-stage flip-stage--tap ${swipeOn ? 'flip-stage--swipe' : ''}`}
            role="button"
            tabIndex={-1}
            aria-label={revealed ? 'הפוך חזרה לשאלה' : 'הפוך לתשובה'}
            onClick={onCardTap}
            {...swipe.handlers}
          >
            <div
              className="swipe-layer"
              style={swipe.dx ? { transform: `translateX(${swipe.dx}px) rotate(${swipe.dx / 40}deg)`, transition: 'none' } : undefined}
            >
              <div key={`${current.id}:${revealed}`} className={flipping ? 'flip-out' : entry === 'flip' ? 'flip-in' : 'card-enter'}>
                <CardFace card={current} revealed={revealed} image={imageStudy} />
              </div>
              {revealed && Math.abs(swipe.dx) > 30 && (
                <span className={`swipe-badge swipe-badge--${swipe.dx > 0 ? 'good' : 'again'}`} style={{ opacity: Math.min(1, (Math.abs(swipe.dx) - 30) / 60) }}>
                  {swipe.dx > 0 ? 'טוב' : 'שוב'}
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      <div className={`study__actions ${wide ? 'study__actions--wide' : ''}`}>
        {isLeech(info(current.id) ?? current) && (
          <div className="leech-bar">
            <span className="badge badge--leech">עלוקה</span>
            <button type="button" className="link-btn" onClick={editNow}>
              ערוך עכשיו
            </button>
            <button type="button" className="link-btn" onClick={copySplitPrompt}>
              העתק פרומפט לפיצול
            </button>
          </div>
        )}
        {revealed ? (
          <RatingButtons
            onRate={rate}
            suggested={suggested}
            problem={current.type === 'problem'}
            repeats={{
              again: session.current?.kind !== 'final',
              hard: session.current?.kind !== 'final' && (info(current.id)?.mastery ?? 0) < STUDY.hardLeavesFromMastery,
            }}
          />
        ) : variant ? (
          <div className="row" style={{ gap: 8 }}>
            <Button size="lg" className="spacer" onClick={revealAll}>
              פתרון מלא
            </Button>
            <Button variant="primary" size="lg" className="spacer" onClick={reveal}>
              {stepsShown === 0 ? 'הצג שלב ראשון' : `השלב הבא · ${stepsShown + 1}/${totalSteps}`}
            </Button>
          </div>
        ) : (
          <Button variant="primary" size="lg" block onClick={reveal} style={{ height: 60, fontSize: 18, borderRadius: 16 }}>
            הצג תשובה
          </Button>
        )}
      </div>
      </div>

      <div className="study__keys">
        {revealed ? (
          <>
            <span>מקשים:</span>
            {(['שוב', 'קשה', 'טוב', 'קל'] as const).map((l, i) => (
              <span key={l}>
                <Kbd>{i + 1}</Kbd> {l}
              </span>
            ))}
          </>
        ) : (
          <>
            <span>
              <Kbd>Space</Kbd> {variant ? 'השלב הבא' : 'הצג תשובה'}
            </span>
            {!variant && <span>או לחיצה על הכרטיס</span>}
          </>
        )}
        <span>
          <Kbd>E</Kbd> עריכה
        </span>
      </div>
      {deleteOpen && (
        <Sheet title="למחוק את הכרטיס?" onClose={() => setDeleteOpen(false)}>
          <div className="stack" style={{ gap: 10 }}>
            <div className="muted" style={{ fontSize: 14.5, lineHeight: 1.6 }}>
              {current.type === 'image'
                ? 'המלבן יוסר מהתמונה, יחד עם הכרטיסים שלו.'
                : current.type === 'cloze'
                  ? 'רק ההשלמה הזו תימחק. אם תשמרו שוב את הטקסט בעורך, היא תיווצר מחדש.'
                  : 'הכרטיס וההתקדמות שלו יימחקו.'}{' '}
              אפשר לבטל בשניות הראשונות.
            </div>
            <Button variant="danger" size="lg" block icon="trash" onClick={() => deleteCurrent(false)}>
              מחיקת הכרטיס
            </Button>
            {siblings.length > 1 && (current.type === 'image' || current.type === 'cloze') && (
              <Button size="lg" block onClick={() => deleteCurrent(true)} style={{ color: 'var(--again)' }}>
                {current.type === 'image' ? `מחיקת התמונה וכל ${siblings.length} הכרטיסים שלה` : `מחיקת הטקסט וכל ${siblings.length} ההשלמות שלו`}
              </Button>
            )}
            <Button variant="ghost" size="lg" block onClick={() => setDeleteOpen(false)}>
              ביטול
            </Button>
          </div>
        </Sheet>
      )}
      {undo ? (
        <div className="toast toast--action" role="status">
          <span>{undo.text}</span>
          <button type="button" className="link-btn toast__action" onClick={undo.run}>
            ביטול
          </button>
        </div>
      ) : (
        toast
      )}
    </div>
  )
}
