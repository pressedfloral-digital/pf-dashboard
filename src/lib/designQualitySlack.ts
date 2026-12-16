/**
 * The Slack message a designer gets with their week's Design Quality score and
 * feedback. Pure — no I/O — so it can be tested.
 */
import { RUBRIC_MAX } from './designQualityRubric.ts';
import { byWeek, fullMarkNotes, missedLines, pieceScore, type MyFrame } from './designQualityMine.ts';

// Slack allows 3,000 characters in a section and 50 blocks in a message.
const MAX_SECTION = 2900;
const MAX_BLOCKS = 50;
// Notes are only cut shorter than this if the message wouldn't fit otherwise.
const NOTE_LENGTHS = [1000, 300, 100];

export type SlackBlock = Record<string, unknown>;

/** Stops a note from turning into a link or pinging a channel. */
export function slackEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const pct = (n: number) => `${n.toFixed(1)}%`;
const week = (iso: string) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function quote(note: string, max: number): string {
  const text = note.trim();
  // Cut before escaping, so an escaped character is never split.
  return slackEscape(text.length > max ? `${text.slice(0, max)}…` : text)
    .split('\n').map(l => `>${l}`).join('\n');
}

/** Packs pieces of text into as few sections as fit Slack's limit. */
function sections(parts: string[]): SlackBlock[] {
  const out: string[] = [];
  for (const raw of parts) {
    const part = raw.slice(0, MAX_SECTION);
    const last = out[out.length - 1];
    if (last !== undefined && last.length + part.length + 1 <= MAX_SECTION) out[out.length - 1] = `${last}\n${part}`;
    else out.push(part);
  }
  return out.map(text => ({ type: 'section', text: { type: 'mrkdwn', text } }));
}

/**
 * `frames` is everything graded for the designer, so the week can be compared
 * with the one before. Null when nothing is graded for `weekOf`.
 */
export function buildScoreMessage(frames: MyFrame[], weekOf: string, link: string, updated = false): { text: string; blocks: SlackBlock[] } | null {
  const weeks = byWeek(frames);
  const now = weeks.find(w => w.weekOf === weekOf);
  if (!now) return null;
  const before = weeks.find(w => w.weekOf < weekOf);
  const diff = before ? Math.round((now.pct - before.pct) * 10) / 10 : null;

  const title = `${updated ? 'Updated: your' : 'Your'} design quality score for the week of ${week(weekOf)}: ${pct(now.pct)}`;
  const intro = [`*${title}*`];
  if (before && diff !== null) {
    intro.push(diff === 0 ? `Same as the week of ${week(before.weekOf)}`
      : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(1)} pts from the week of ${week(before.weekOf)}`);
  }

  const build = (noteLength: number): SlackBlock[] => {
    const blocks = sections(intro);
    for (const f of now.frames) {
      const parts = [`*Order #${slackEscape(f.orderNum)}: ${pct((pieceScore(f) / RUBRIC_MAX) * 100)}*${f.variantTitle ? `  ${slackEscape(f.variantTitle)}` : ''}`];
      if (f.notes?.trim()) parts.push(quote(f.notes, noteLength));
      const missed = missedLines(f);
      if (!missed.length) parts.push('Full marks on every line.');
      for (const m of missed) {
        parts.push(`• *${m.score > 0 ? '−½' : '−1'}* ${slackEscape(m.text)}${m.note?.trim() ? `\n${quote(m.note, noteLength)}` : ''}`);
      }
      for (const p of fullMarkNotes(f)) parts.push(`• *Full marks* ${slackEscape(p.text)}\n${quote(p.note, noteLength)}`);
      blocks.push({ type: 'divider' }, ...sections(parts));
    }
    // A plain link: Slack buttons need an app that listens for clicks.
    blocks.push({ type: 'divider' }, ...sections([`*<${link}|See photos and full feedback>*`]));
    return blocks;
  };
  const tries = NOTE_LENGTHS.map(build);
  return { text: title, blocks: tries.find(b => b.length <= MAX_BLOCKS) ?? tries[tries.length - 1] };
}
