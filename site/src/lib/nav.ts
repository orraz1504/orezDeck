import type { SessionSize, StudyMode } from './types'
import type { NavigateFunction } from 'react-router-dom'

/**
 * "Back" that never leaves the app: goes back when there's in-app history,
 * otherwise (opened from a link, after a reload, or as the first screen of the
 * home-screen app) goes to `fallback`.
 */
export function goBack(navigate: NavigateFunction, fallback: string) {
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
  if (idx > 0) navigate(-1)
  else navigate(fallback, { replace: true })
}

/** Study URL for a deck; `tag` limits the session to one category. */
export function studyUrl(deckId: string, mode: StudyMode, size: SessionSize, tag?: string | null): string {
  const q = new URLSearchParams({ mode, size: String(size) })
  if (tag) q.set('tag', tag)
  return `/deck/${deckId}/study?${q}`
}

/**
 * Where an editor should go after saving: the `return` query param when it's
 * an in-app study path (set by "ערוך עכשיו"), otherwise null.
 */
export function returnPath(params: URLSearchParams): string | null {
  const r = params.get('return')
  return r && /^\/deck\/[^/]+\/study(\?|$)/.test(r) ? r : null
}

/** History state on an editor opened from a study session (see StudyPage's editNow). */
export interface FromStudyState {
  fromStudy?: boolean
}

/**
 * Leaving an editor (save, cancel or delete) that was opened from a study session: back to
 * the parked session. Steps back in history when the study screen is the entry right behind
 * (so the history doesn't fill up with study screens); otherwise (reload in a new tab, a
 * pasted link) replaces the editor with the study path. Returns false when the editor wasn't
 * opened from a session, so the caller does its usual thing.
 */
export function leaveToStudy(navigate: NavigateFunction, params: URLSearchParams, state: unknown): boolean {
  const ret = returnPath(params)
  if (!ret) return false
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0
  if ((state as FromStudyState | null)?.fromStudy && idx > 0) navigate(-1)
  else navigate(ret, { replace: true })
  return true
}
