/** Cards as text for Claude to review: a prompt, then the cards in the import format (numbered). */
import { targetLabel, targetsOf } from '../occlusion'
import type { Card } from '../types'
import { clozeTextOf, groupByNote } from './faces'

const round = (n: number) => +n.toFixed(3)

/** One source (a card, a cloze text, an image) in the import format of docs/claude-import-prompt.md. */
function toItem(group: Card[], fileOf: (imageId: string) => string | undefined): Record<string, unknown> {
  const c = group[0]
  const file = c.imageId ? fileOf(c.imageId) : undefined
  const tags = c.tags.length ? c.tags : undefined
  const answer_image = file
  switch (c.type) {
    case 'cloze':
      return { type: 'cloze', text: clozeTextOf(group).text, back: c.back || undefined, answer_image, tags }
    case 'problem':
      return { type: 'problem', group: c.group, front: c.front, variants: c.variants, tags }
    case 'image': {
      const asked = new Set(group.map((x) => x.maskId))
      const masks = targetsOf(c.masks ?? [])
        .filter((t) => asked.has(t.key) || t.masks.some((m) => asked.has(m.id)))
        .flatMap((t) =>
          t.masks.map((m) => ({ label: m.label || targetLabel(t.masks), box: [m.x, m.y, m.w, m.h].map(round), hint: m.hint, note: m.note })),
        )
      return { type: 'image', image: file ?? 'missing', mode: c.occlusionMode === 'hideAll' ? 'hide_all' : 'hide_one', prompt: c.prompt || undefined, masks, extra: c.extra || undefined, tags }
    }
    default:
      return { type: 'basic', front: c.front, back: c.back, answer_image, tags }
  }
}

export function buildClaudeText(prompt: string, deckName: string, cards: Card[], fileOf: (imageId: string) => string | undefined): string {
  // One card per line: compact, and still valid JSON.
  const lines = groupByNote(cards).map((g, i) => '    ' + JSON.stringify({ n: i + 1, ...toItem(g, fileOf) }))
  return `${prompt.trim()}\n\n---\n\n\`\`\`json\n{\n  "deck": ${JSON.stringify(deckName)},\n  "cards": [\n${lines.join(',\n')}\n  ]\n}\n\`\`\`\n`
}
