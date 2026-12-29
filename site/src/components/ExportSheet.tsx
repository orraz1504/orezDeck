import { useState } from 'react'
import { exportCards, type ExportFormat, type ExportResult } from '../data/exportOps'
import { downloadFile } from '../lib/export/files'
import { cardsLabel, n } from '../lib/format'
import type { Card, Deck } from '../lib/types'
import { Button, Segmented, Sheet } from './ui'

export interface ExportScope {
  key: string
  label: string
  cards: Card[]
}

const FORMATS: { key: ExportFormat; title: string; desc: string }[] = [
  { key: 'page', title: 'לחברים', desc: 'דף אחד שנפתח בכל טלפון ומחשב, בלי האפליקציה. מקישים על שאלה ורואים תשובה.' },
  { key: 'anki', title: 'ל-Anki', desc: 'קובץ apkg עם תמונות, נוסחאות, השלמות ותגיות. פותחים אותו והכרטיסים נכנסים ל-Anki.' },
  { key: 'claude', title: 'לבדיקה אצל Claude', desc: 'הכרטיסים עם הוראות בדיקה: טעויות, ניסוח לא ברור, כפילויות וחוסרים.' },
]

const HOW_TO: Record<ExportFormat, string> = {
  page: 'שלחו את הקובץ ב-WhatsApp או במייל.',
  anki: 'ב-Anki: פתיחת הקובץ, או File → Import. ייצוא חוזר מעדכן את הכרטיסים הקיימים ולא מכפיל אותם.',
  claude: 'צרפו את הקובץ לשיחה עם Claude, או העתיקו והדביקו. כדאי לצרף גם את חומר הלימוד.',
}

function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${n(Math.max(1, Math.round(bytes / 1024)))}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/** Export cards to friends, Anki or Claude. `scopes`: what can be exported, the default first. */
export function ExportSheet({ deck, scopes, onClose }: { deck: Deck; scopes: ExportScope[]; onClose: () => void }) {
  const [scopeKey, setScopeKey] = useState(scopes[0].key)
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<{ format: ExportFormat; result: ExportResult } | null>(null)
  const scope = scopes.find((s) => s.key === scopeKey) ?? scopes[0]

  const run = async (format: ExportFormat) => {
    setMessage(null)
    setBusy('מכין את הקובץ…')
    try {
      setDone({ format, result: await exportCards(format, deck, scope.cards, setBusy) })
    } catch (e) {
      console.error(e)
      setMessage('הייצוא נכשל. אם אין חיבור לאינטרנט, נסו שוב כשיהיה.')
    } finally {
      setBusy(null)
    }
  }

  const share = async (file: File) => {
    try {
      await navigator.share({ files: [file] })
    } catch (e) {
      // Closing the share menu isn't an error.
      if (!(e instanceof DOMException && e.name === 'AbortError')) setMessage('השיתוף נכשל. אפשר להוריד את הקובץ ולשלוח אותו.')
    }
  }

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setMessage('הועתק. הדביקו בשיחה עם Claude.')
    } catch {
      setMessage('ההעתקה נכשלה')
    }
  }

  const status = (busy || message) && (
    <div className="muted" role="status" style={{ fontSize: 14 }}>
      {busy ?? message}
    </div>
  )

  if (done) {
    const { file, count, skipped, missingImages, text } = done.result
    const canShare = !!navigator.canShare?.({ files: [file] })
    return (
      <Sheet title="הקובץ מוכן" onClose={onClose}>
        <div className="stack" style={{ gap: 4 }}>
          <bdi style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{file.name}</bdi>
          <div className="muted" style={{ fontSize: 14 }}>
            {cardsLabel(count)} · <span className="num">{fileSize(file.size)}</span>
          </div>
        </div>
        {(skipped > 0 || missingImages > 0) && (
          <div style={{ fontSize: 14, color: 'var(--hard)' }}>
            {missingImages > 0 && `${n(missingImages)} תמונות לא נטענו. `}
            {skipped > 0 && `${n(skipped)} כרטיסים לא נכללו כי חסר בהם תוכן או תמונה.`}
          </div>
        )}
        <div className="muted" style={{ fontSize: 14 }}>
          {HOW_TO[done.format]}
        </div>
        <div className="stack" style={{ gap: 10 }}>
          {canShare && (
            <Button variant="primary" size="lg" block onClick={() => share(file)}>
              שיתוף
            </Button>
          )}
          <Button variant={canShare ? 'secondary' : 'primary'} size="lg" block onClick={() => downloadFile(file)}>
            הורדה
          </Button>
          {text && (
            <Button size="lg" block onClick={() => copy(text)}>
              {file.name.endsWith('.zip') ? 'העתקת הטקסט (בלי התמונות)' : 'העתקת הטקסט'}
            </Button>
          )}
          <Button variant="ghost" block onClick={() => (setDone(null), setMessage(null))}>
            פורמט אחר
          </Button>
        </div>
        {status}
      </Sheet>
    )
  }

  return (
    <Sheet title="ייצוא ושיתוף" onClose={onClose}>
      {scopes.length > 1 ? (
        <Segmented label="מה לייצא" value={scope.key} onChange={setScopeKey} options={scopes.map((s) => ({ value: s.key, label: <bdi>{`${s.label} (${n(s.cards.length)})`}</bdi> }))} />
      ) : (
        <div className="muted" style={{ fontSize: 14 }}>
          {scope.label} · {cardsLabel(scope.cards.length)}
        </div>
      )}
      <div className="stack" style={{ gap: 10 }}>
        {FORMATS.map((f) => (
          <button key={f.key} type="button" className="mode-card" disabled={!!busy} onClick={() => run(f.key)}>
            <span className="stack" style={{ gap: 2 }}>
              <span className="mode-card__title">{f.title}</span>
              <span className="mode-card__desc">{f.desc}</span>
            </span>
          </button>
        ))}
      </div>
      {status}
      <div className="faint" style={{ fontSize: 13 }}>
        רק תוכן הכרטיסים יוצא. ההתקדמות והדירוגים שלך לא נכללים.
      </div>
    </Sheet>
  )
}
