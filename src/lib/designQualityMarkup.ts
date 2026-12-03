/**
 * Markup a grader draws on a frame's photo. Stored as shapes rather than a
 * flattened image, so it stays editable and the photo isn't copied.
 *
 * Coordinates are in photo units: the photo is always UNITS wide, and its
 * height follows from its own proportions.
 */
export const UNITS = 1000;

// c is a MARKUP_COLORS value; w is a PEN_SIZES width, left out when it's the usual one.
export type MarkupItem =
  | { t: 'pen'; c: string; w?: number; p: number[] } // x, y, x, y, …
  | { t: 'arrow' | 'circle'; c: string; w?: number; x1: number; y1: number; x2: number; y2: number }
  | { t: 'text'; c: string; x: number; y: number; s: string };

export interface TemplatePlacement {
  file: string;
  x: number; y: number; w: number; h: number;
  r: 0 | 90 | 180 | 270;
  o: number;   // opacity, 0.1–1
  on: boolean; // shown or hidden
}

/** What's on a photo: the drawings and the template over it. */
export interface Annotations {
  items: MarkupItem[];
  template: TemplatePlacement | null;
}

export interface Markup extends Annotations {
  v: 1;
  /** The copy the grader saved as the annotated version, which Results shows.
   *  The fields above are their working copy and save as they go. */
  saved?: Annotations;
}

/** Not a real colour: drawn as a sparkly gold pattern. */
export const GLITTER = 'glitter';
export const MARKUP_COLORS = [
  { value: '#e11d48', label: 'Red' },
  { value: '#f472b6', label: 'Pink' },
  { value: '#9333ea', label: 'Purple' },
  { value: '#2563eb', label: 'Blue' },
  { value: '#16a34a', label: 'Green' },
  { value: '#111827', label: 'Black' },
  { value: GLITTER, label: 'Glitter' },
];
export const PEN_SIZES = [
  { value: 3, label: 'Thin' },
  { value: 6, label: 'Medium' },
  { value: 12, label: 'Thick' },
  { value: 20, label: 'Extra thick' },
];
export const DEFAULT_PEN = 6;
const MAX_ITEMS = 400;
const MAX_PEN_NUMBERS = 6000;
export const MAX_TEXT = 200;

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 20000 ? Math.round(v) : null;

function cleanItem(raw: unknown): MarkupItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const i = raw as Record<string, unknown>;
  const c = (MARKUP_COLORS.find(m => m.value === i.c) ?? MARKUP_COLORS[0]).value;
  const size = PEN_SIZES.find(s => s.value === i.w)?.value ?? DEFAULT_PEN;
  const w = size === DEFAULT_PEN ? {} : { w: size };
  if (i.t === 'pen' && Array.isArray(i.p)) {
    const p = i.p.slice(0, MAX_PEN_NUMBERS).map(num);
    return p.length >= 4 && p.length % 2 === 0 && !p.includes(null) ? { t: 'pen', c, ...w, p: p as number[] } : null;
  }
  if (i.t === 'arrow' || i.t === 'circle') {
    const [x1, y1, x2, y2] = [num(i.x1), num(i.y1), num(i.x2), num(i.y2)];
    return x1 === null || y1 === null || x2 === null || y2 === null ? null : { t: i.t, c, ...w, x1, y1, x2, y2 };
  }
  if (i.t === 'text') {
    const [x, y, s] = [num(i.x), num(i.y), String(i.s ?? '').trim().slice(0, MAX_TEXT)];
    return x === null || y === null || !s ? null : { t: 'text', c, x, y, s };
  }
  return null;
}

function cleanTemplate(raw: unknown): TemplatePlacement | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  const [x, y, w, h] = [num(t.x), num(t.y), num(t.w), num(t.h)];
  if (typeof t.file !== 'string' || !t.file || x === null || y === null || !w || !h || w < 0 || h < 0) return null;
  return {
    file: t.file.slice(0, 300), x, y, w, h,
    r: t.r === 90 || t.r === 180 || t.r === 270 ? t.r : 0,
    o: typeof t.o === 'number' && t.o >= 0.1 && t.o <= 1 ? t.o : 0.5,
    on: t.on !== false,
  };
}

function cleanAnnotations(raw: unknown): Annotations | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as { items?: unknown; template?: unknown };
  const items = (Array.isArray(m.items) ? m.items : []).slice(0, MAX_ITEMS).map(cleanItem).filter((i): i is MarkupItem => !!i);
  const template = cleanTemplate(m.template);
  return items.length || template ? { items, template } : null;
}

/** Validates markup from the browser; null when there's nothing to keep. */
export function cleanMarkup(raw: unknown): Markup | null {
  const now = cleanAnnotations(raw);
  const saved = cleanAnnotations((raw as { saved?: unknown } | null | undefined)?.saved);
  if (!now && !saved) return null;
  return { v: 1, ...(now ?? { items: [], template: null }), ...(saved ? { saved } : {}) };
}

/** The annotated version a photo would save right now. Its template always
 *  shows, even if the grader has it hidden while they work. */
export function annotatedVersion(markup: Markup | null | undefined): Annotations | null {
  const now = cleanAnnotations(markup);
  return now && { ...now, template: now.template && { ...now.template, on: true } };
}

/**
 * Where the saved annotated version stands: 'none' when there's nothing on the
 * photo to save, 'unsaved' when nothing has been saved yet, 'changed' when the
 * photo has been edited since, or 'saved'.
 */
export function annotatedStatus(markup: Markup | null | undefined): 'none' | 'unsaved' | 'changed' | 'saved' {
  const now = annotatedVersion(markup);
  const saved = cleanAnnotations(markup?.saved);
  if (!saved) return now ? 'unsaved' : 'none';
  return JSON.stringify(now) === JSON.stringify(saved) ? 'saved' : 'changed';
}

/** Breaks a note into short lines so it stays on the photo. */
export function wrapText(s: string, max = 28): string[] {
  const lines: string[] = [];
  for (const word of s.split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && last.length + 1 + word.length <= max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** Where to draw a template that's been turned by quarter turns inside its box. */
export function templateTransform({ x, y, w, h, r }: TemplatePlacement): { transform: string; width: number; height: number } {
  const side = r === 90 || r === 270;
  const origin = r === 90 ? [x + w, y] : r === 180 ? [x + w, y + h] : r === 270 ? [x, y + h] : [x, y];
  return { transform: `translate(${origin[0]} ${origin[1]}) rotate(${r})`, width: side ? h : w, height: side ? w : h };
}
