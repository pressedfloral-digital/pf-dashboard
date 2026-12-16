/**
 * My Quality: a designer's own graded frames, summed up. Pure — no I/O — so it
 * runs in the browser and in tests. Scores use the same math as the managers'
 * Results view (designQualityReport.ts).
 */
import { RUBRIC, RUBRIC_MAX } from './designQualityRubric.ts';
import { missedLines, pieceScore } from './designQualityReport.ts';

/** What a designer sees for one frame. Leaves out who graded it and how long it took. */
export interface MyFrame {
  id: number;
  weekOf: string;
  orderNum: string;
  variantTitle: string | null;
  scores: Record<string, number>;
  criterionNotes: Record<string, string>;
  notes: string | null;
}

export interface FocusLine { key: string; text: string; section: string; frames: number; lost: number }
export interface Week { weekOf: string; pct: number; frames: MyFrame[] }

/** How many of the latest graded weeks "What to work on" looks at. */
export const FOCUS_WEEKS = 8;

export function pctOf(frames: MyFrame[]): number | null {
  return frames.length ? (frames.reduce((t, f) => t + pieceScore(f), 0) / (frames.length * RUBRIC_MAX)) * 100 : null;
}

/** Graded weeks, newest first. */
export function byWeek(frames: MyFrame[]): Week[] {
  const weeks = new Map<string, MyFrame[]>();
  for (const f of frames) weeks.set(f.weekOf, [...(weeks.get(f.weekOf) ?? []), f]);
  return [...weeks.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([weekOf, fs]) => ({ weekOf, frames: fs, pct: pctOf(fs)! }));
}

/**
 * The latest month with grades and the month before it. Grading runs behind, so
 * the current month is often still empty. A week belongs to the month its Monday
 * is in, like Results.
 */
export function monthScores(frames: MyFrame[]): { month: string; pct: number; previous: number | null } | null {
  if (!frames.length) return null;
  const month = frames.reduce((m, f) => (f.weekOf > m ? f.weekOf : m), '').slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
  const inMonth = (mo: string) => pctOf(frames.filter(f => f.weekOf.startsWith(mo)));
  return { month, pct: inMonth(month)!, previous: inMonth(prev) };
}

/** The rubric lines that cost the most points. */
export function focusLines(frames: MyFrame[], limit = 3): FocusLine[] {
  return RUBRIC.flatMap(s => s.criteria.map(c => {
    const missed = frames.filter(f => (f.scores[c.key] ?? 0) < 1);
    return {
      key: c.key, text: c.text, section: s.title, frames: missed.length,
      lost: missed.reduce((t, f) => t + 1 - (f.scores[c.key] ?? 0), 0),
    };
  })).filter(l => l.lost > 0).sort((a, b) => b.lost - a.lost).slice(0, limit);
}

/** Notes the grader left on lines that got full marks, which missedLines skips. */
export function fullMarkNotes(f: MyFrame): { text: string; note: string }[] {
  return RUBRIC.flatMap(s => s.criteria)
    .filter(c => (f.scores[c.key] ?? 0) >= 1 && f.criterionNotes[c.key]?.trim())
    .map(c => ({ text: c.text, note: f.criterionNotes[c.key] }));
}

export { missedLines, pieceScore };
