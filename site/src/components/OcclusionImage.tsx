import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { labelFits, targetMasks, targetNumber } from '../lib/occlusion'
import type { ImageDirection, Mask, OcclusionMode, RevealStyle } from '../lib/types'

interface Props {
  src: string | null
  width?: number
  height?: number
  masks: Mask[]
  /** The card's target key (a box id or "g:<group>", see lib/occlusion). */
  targetKey?: string
  mode: OcclusionMode
  /** 'image': the box disappears and the original image shows through. */
  revealStyle?: RevealStyle
  revealed: boolean
  caption?: string
  direction?: ImageDirection
  /** Hide one: boxes of the image already asked this session stay covered too (their answers would leak). */
  covered?: ReadonlySet<string>
  /** Answer side: uncover every other box (the whole image). */
  showAll?: boolean
  /** "Where is …?" question: a tap on the image, in 0–1 coordinates. */
  onTap?: (p: { x: number; y: number }) => void
  /** Where the tap landed, and whether it hit (answer side of "where is …?"). */
  tap?: { x: number; y: number; hit: boolean }
  /** Called with whether the answer label fits inside its box (else the caller shows it below). */
  onLabelFit?: (fits: boolean) => void
}

const box = (m: Mask) => ({
  left: `${m.x * 100}%`,
  top: `${m.y * 100}%`,
  width: `${m.w * 100}%`,
  height: `${m.h * 100}%`,
})

/** Rendered width of an element (follows resizes). */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

/**
 * Renders an image with occlusion masks in relative (0–1) coordinates.
 * "hideOne": only the target is covered (plus boxes already asked this session).
 * "hideAll": every mask is covered, the target is highlighted.
 * "Where is …?" cards cover every box alike and take a tap.
 */
export function OcclusionImage({
  src,
  width,
  height,
  masks,
  targetKey,
  mode,
  revealStyle = 'label',
  revealed,
  caption,
  direction = 'name',
  covered,
  showAll = false,
  onTap,
  tap,
  onLabelFit,
}: Props) {
  const [ref, stageW] = useWidth()
  const target = new Set(targetMasks(masks, targetKey).map((m) => m.id))
  const locate = direction === 'locate'
  const aspect = width && height ? height / width : 0.75
  const number = targetNumber(masks, targetKey)

  // The label goes inside the box only when it fits in every box of the target (the label is the
  // same for all of them); otherwise the box shows its number and the label goes under the image.
  const label = masks.find((m) => target.has(m.id) && m.label.trim())?.label ?? ''
  const fits =
    revealStyle === 'label' && stageW > 0 && masks.filter((m) => target.has(m.id)).every((m) => labelFits(label, m.w * stageW, m.h * stageW * aspect))
  useEffect(() => {
    if (revealed && stageW > 0) onLabelFit?.(fits)
  }, [fits, revealed, stageW, onLabelFit])

  const onClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!onTap) return
    e.stopPropagation() // not a flip of the card
    const r = e.currentTarget.getBoundingClientRect()
    onTap({ x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) })
  }

  return (
    <div
      ref={ref}
      className={`occ-stage ${onTap ? 'occ-stage--tap' : ''}`}
      style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined}
      onClick={onTap ? onClick : undefined}
    >
      {src ? <img src={src} alt="" width={width} height={height} /> : <div className="occ-stage__placeholder" />}
      {!src && caption && <div className="occ-stage__caption">{caption}</div>}

      {masks.map((m) => {
        if (target.has(m.id)) {
          if (!revealed) {
            // "Where is …?": the target looks like every other box.
            if (locate) return <div key={m.id} className="occ-mask occ-mask--other" style={box(m)} />
            return (
              <div key={m.id} className="occ-mask occ-mask--target" style={box(m)}>
                {m.hint ? <bdi className="occ-mask__hint">{m.hint}</bdi> : '?'}
              </div>
            )
          }
          if (revealStyle === 'image' && src) return <div key={m.id} className="occ-mask occ-mask--uncovered" style={box(m)} />
          return (
            <div key={m.id} className="occ-mask occ-mask--revealed" style={box(m)}>
              {fits ? <bdi>{m.label}</bdi> : <span className="num">{number}</span>}
            </div>
          )
        }
        const hidden = !(revealed && showAll) && (m.cover || locate || mode === 'hideAll' || covered?.has(m.id))
        if (hidden) return <div key={m.id} className="occ-mask occ-mask--other" style={box(m)} />
        // Other structures stay visible. Without a real image we draw their labels so the
        // placeholder still reads like a diagram.
        return src ? null : (
          <div key={m.id} className="occ-label" style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%` }}>
            {m.label}
          </div>
        )
      })}
      {tap && (
        <span
          className={`occ-tap ${tap.hit ? 'occ-tap--hit' : 'occ-tap--miss'}`}
          style={{ left: `${tap.x * 100}%`, top: `${tap.y * 100}%` }}
          aria-hidden
        />
      )}
    </div>
  )
}
