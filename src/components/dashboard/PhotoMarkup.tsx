'use client';

// A frame's design photo with zoom, drawing tools and a see-through template.
// Editable when onChange is passed (Grading); otherwise view-only (Results).

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Circle, Eraser, Eye, EyeOff, Hand, Pencil, RotateCw, Trash2, Type, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import {
  DEFAULT_PEN, GLITTER, MARKUP_COLORS, MAX_TEXT, PEN_SIZES, UNITS, templateTransform, wrapText,
  type Annotations, type Markup, type MarkupItem, type TemplatePlacement,
} from '@/lib/designQualityMarkup';

type Tool = 'move' | 'pen' | 'arrow' | 'circle' | 'text' | 'erase' | 'template';
interface DesignTemplate { file: string; name: string; url: string }
interface Point { x: number; y: number }

const TOOLS: { id: Tool; label: string; Icon: typeof Hand }[] = [
  { id: 'move', label: 'Move around', Icon: Hand },
  { id: 'pen', label: 'Draw', Icon: Pencil },
  { id: 'arrow', label: 'Arrow', Icon: ArrowUpRight },
  { id: 'circle', label: 'Circle', Icon: Circle },
  { id: 'text', label: 'Text', Icon: Type },
  { id: 'erase', label: 'Erase', Icon: Eraser },
];
const ZOOMS = [1, 1.5, 2, 3, 4];
const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;
const MIN_TEMPLATE = 80;

const BTN = 'inline-flex h-8 items-center justify-center gap-1 rounded-md border px-2 text-xs font-medium disabled:opacity-40';
const OFF = 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50';
const ON = 'border-indigo-600 bg-indigo-600 text-white';

type Drag =
  | { kind: 'pan'; sx: number; sy: number; left: number; top: number }
  | { kind: 'draw'; item: MarkupItem }
  | { kind: 'text' }
  | { kind: 'template'; from: Point; start: TemplatePlacement; corner: string | null; now: TemplatePlacement };

export default function PhotoMarkup({ pieceId, value, onChange, original = false, savedTemplateUrl }: {
  pieceId: number;
  value: Annotations | null | undefined;
  /** Show just the photo, with nothing over it. */
  original?: boolean;
  /** Link to the one template used, for viewers who can't list them all (My Quality). */
  savedTemplateUrl?: string | null;
  onChange?: (markup: Markup | null) => void;
}) {
  const editable = !!onChange;
  const [ratio, setRatio] = useState<number | null>(null); // photo height ÷ width
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [items, setItems] = useState<MarkupItem[]>(value?.items ?? []);
  const [template, setTemplate] = useState<TemplatePlacement | null>(value?.template ?? null);
  const [history, setHistory] = useState<MarkupItem[][]>([]);
  const [templates, setTemplates] = useState<DesignTemplate[]>([]);
  const [tool, setTool] = useState<Tool>('move');
  const [color, setColor] = useState(MARKUP_COLORS[0].value);
  const [size, setSize] = useState(DEFAULT_PEN);
  const [zoom, setZoom] = useState(1);
  const [showMarkup, setShowMarkup] = useState(true);
  const [draft, setDraft] = useState<MarkupItem | null>(null);
  const [textAt, setTextAt] = useState<Point | null>(null);
  const glitterId = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const center = useRef<Point | null>(null);

  const height = UNITS * (ratio ?? 0.8);

  const listTemplates = savedTemplateUrl === undefined;
  useEffect(() => {
    if (!listTemplates) return;
    let live = true;
    fetch('/api/design-quality/templates')
      .then(r => (r.ok ? r.json() : { templates: [] }))
      .then(d => { if (live) setTemplates(d.templates ?? []); })
      .catch(() => { /* the photo still works without templates */ });
    return () => { live = false; };
  }, [listTemplates]);

  const emit = (nextItems: MarkupItem[], nextTemplate: TemplatePlacement | null) =>
    onChange?.(nextItems.length || nextTemplate ? { v: 1, items: nextItems, template: nextTemplate } : null);
  const commitItems = (next: MarkupItem[]) => {
    setHistory(h => [...h.slice(-49), items]);
    setItems(next);
    emit(next, template);
  };
  const commitTemplate = (next: TemplatePlacement | null) => { setTemplate(next); emit(items, next); };
  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory(history.slice(0, -1));
    setItems(prev);
    emit(prev, template);
  };

  // Zoom around whatever is in the middle of the view.
  const changeZoom = (step: 1 | -1) => {
    const next = ZOOMS[ZOOMS.indexOf(zoom) + step];
    const box = boxRef.current;
    if (!next || !box) return;
    center.current = {
      x: (box.scrollLeft + box.clientWidth / 2) / box.scrollWidth,
      y: (box.scrollTop + box.clientHeight / 2) / box.scrollHeight,
    };
    setZoom(next);
  };
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box || !center.current) return;
    box.scrollLeft = center.current.x * box.scrollWidth - box.clientWidth / 2;
    box.scrollTop = center.current.y * box.scrollHeight - box.clientHeight / 2;
    center.current = null;
  }, [zoom]);

  const pointAt = (e: React.PointerEvent): Point => {
    const r = svgRef.current!.getBoundingClientRect();
    const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, 0), max));
    return { x: clamp(((e.clientX - r.left) / r.width) * UNITS, UNITS), y: clamp(((e.clientY - r.top) / r.height) * height, height) };
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || drag.current) return;
    const p = pointAt(e);
    if (tool === 'move') {
      const box = boxRef.current;
      // Touch scrolls on its own.
      if (e.pointerType !== 'mouse' || !box) return;
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, left: box.scrollLeft, top: box.scrollTop };
    } else if (tool === 'template') {
      if (!template) return;
      drag.current = { kind: 'template', from: p, start: template, now: template, corner: (e.target as SVGElement).dataset.corner ?? null };
    } else if (tool === 'text') {
      drag.current = { kind: 'text' };
    } else if (tool === 'pen') {
      drag.current = { kind: 'draw', item: { t: 'pen', c: color, w: size, p: [p.x, p.y] } };
    } else if (tool === 'arrow' || tool === 'circle') {
      drag.current = { kind: 'draw', item: { t: tool, c: color, w: size, x1: p.x, y1: p.y, x2: p.x, y2: p.y } };
    } else return;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') {
      boxRef.current!.scrollLeft = d.left - (e.clientX - d.sx);
      boxRef.current!.scrollTop = d.top - (e.clientY - d.sy);
      return;
    }
    const p = pointAt(e);
    if (d.kind === 'template') {
      d.now = placeTemplate(d.start, d.corner, p.x - d.from.x, p.y - d.from.y);
      setTemplate(d.now);
    } else if (d.kind === 'draw') {
      const i = d.item;
      if (i.t === 'pen') {
        const [lx, ly] = i.p.slice(-2);
        if (Math.hypot(p.x - lx, p.y - ly) < 4) return;
        d.item = { ...i, p: [...i.p, p.x, p.y] };
      } else if (i.t !== 'text') {
        d.item = { ...i, x2: p.x, y2: p.y };
      }
      setDraft(d.item);
    }
  };

  const onUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === 'template') commitTemplate(d.now);
    // Opened on release: opening on press would lose focus straight away.
    if (d.kind === 'text') setTextAt(pointAt(e));
    if (d.kind === 'draw') {
      setDraft(null);
      const i = d.item;
      const bigEnough = i.t === 'pen' ? i.p.length >= 4 : i.t !== 'text' && Math.hypot(i.x2 - i.x1, i.y2 - i.y1) > 12;
      if (bigEnough) commitItems([...items, i]);
    }
  };

  const onCancel = () => {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (d?.kind === 'template') setTemplate(d.start);
  };

  const finishText = (s: string) => {
    if (textAt && s.trim()) commitItems([...items, { t: 'text', c: color, x: textAt.x, y: textAt.y, s: s.trim() }]);
    setTextAt(null);
  };

  const chooseTemplate = (file: string) => {
    if (!file) {
      if (tool === 'template') setTool('move');
      commitTemplate(null);
      return;
    }
    // Keep the placement when switching, so it only needs lining up once.
    commitTemplate(template
      ? { ...template, file, on: true }
      : { file, ...insideFrame(height), r: 0, o: 1, on: true });
  };

  const templateUrl = template ? savedTemplateUrl ?? templates.find(t => t.file === template.file)?.url : undefined;
  // Viewing on a phone: bigger buttons, and no box around the photo to shrink it.
  const viewBtn = editable ? '' : 'max-sm:h-11 max-sm:min-w-11';
  const cursor = tool === 'move' ? (zoom > 1 ? 'grab' : 'default') : tool === 'template' ? 'move' : tool === 'text' ? 'text' : 'crosshair';

  return (
    <div className={`space-y-2 rounded-lg border-slate-200 bg-white ${editable ? 'border p-3' : 'sm:border sm:p-3'}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        {editable && (
          <>
            {TOOLS.map(({ id, label, Icon }) => (
              <button key={id} type="button" title={label} aria-label={label} aria-pressed={tool === id} disabled={!ratio}
                onClick={() => { setTool(id); if (id !== 'move') setShowMarkup(true); }} className={`${BTN} ${tool === id ? ON : OFF}`}>
                <Icon size={15} />
              </button>
            ))}
            <button type="button" title="Undo" aria-label="Undo" disabled={!history.length} onClick={undo} className={`${BTN} ${OFF}`}><Undo2 size={15} /></button>
            <button type="button" title="Clear all markup" aria-label="Clear all markup" disabled={!items.length}
              onClick={() => { if (confirm('Clear everything drawn on this photo?')) commitItems([]); }} className={`${BTN} ${OFF}`}><Trash2 size={15} /></button>
          </>
        )}
        <span className="ml-auto flex items-center gap-1.5">
          {/* Always there, so the photo doesn't move when the first mark is made. */}
          <button type="button" title={showMarkup ? 'Hide markup' : 'Show markup'} aria-label={showMarkup ? 'Hide markup' : 'Show markup'} disabled={!items.length || original}
            onClick={() => setShowMarkup(v => !v)} className={`${BTN} ${OFF} ${viewBtn}`}>{showMarkup ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          <button type="button" title="Zoom out" aria-label="Zoom out" disabled={zoom === ZOOMS[0]} onClick={() => changeZoom(-1)} className={`${BTN} ${OFF} ${viewBtn}`}><ZoomOut size={15} /></button>
          <button type="button" title="Zoom in" aria-label="Zoom in" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => changeZoom(1)} className={`${BTN} ${OFF} ${viewBtn}`}><ZoomIn size={15} /></button>
        </span>
      </div>

      {editable && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="flex gap-1">
            {MARKUP_COLORS.map(({ value: c, label }) => (
              <button key={c} type="button" onClick={() => setColor(c)} title={label} aria-label={label} aria-pressed={color === c}
                className={`relative h-5 w-5 overflow-hidden rounded-full border-2 ${color === c ? 'border-slate-400 ring-2 ring-slate-300' : 'border-white'}`}
                style={{ backgroundColor: c === GLITTER ? GLITTER_BASE : c }}>
                {c === GLITTER && <svg viewBox="0 0 24 24" className="absolute inset-0 h-full w-full" aria-hidden><Flecks /></svg>}
              </button>
            ))}
          </span>
          <span className="flex">
            {PEN_SIZES.map(({ value, label }) => (
              <button key={value} type="button" onClick={() => setSize(value)} title={`${label} line`} aria-label={`${label} line`} aria-pressed={size === value}
                className={`grid h-8 w-7 place-items-center rounded-md ${size === value ? 'bg-slate-200' : 'hover:bg-slate-50'}`}>
                <span className="rounded-full bg-slate-700" style={{ width: 3 + value * 0.7, height: 3 + value * 0.7 }} />
              </button>
            ))}
          </span>
        </div>
      )}

      {!original && ((editable && templates.length > 0) || (template && templateUrl)) && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
          {editable && (
            <select aria-label="Template" value={template?.file ?? ''} disabled={!ratio} onChange={e => chooseTemplate(e.target.value)}
              className="h-8 max-w-48 rounded-md border border-slate-200 bg-white px-2">
              <option value="">No template</option>
              {templates.map(t => <option key={t.file} value={t.file}>{t.name}</option>)}
            </select>
          )}
          {template && (
            <>
              <button type="button" onClick={() => commitTemplate({ ...template, on: !template.on })} className={`${BTN} ${OFF} ${viewBtn}`}>
                {template.on ? <EyeOff size={15} /> : <Eye size={15} />}{template.on ? 'Hide template' : 'Show template'}
              </button>
              <label className="flex items-center gap-1.5">Opacity
                <input type="range" min={0.1} max={1} step={0.1} value={template.o} onChange={e => commitTemplate({ ...template, o: Number(e.target.value) })} className="w-20" />
              </label>
              {editable && (
                <>
                  <button type="button" aria-pressed={tool === 'template'} onClick={() => { setTool(tool === 'template' ? 'move' : 'template'); if (!template.on) commitTemplate({ ...template, on: true }); }}
                    className={`${BTN} ${tool === 'template' ? ON : OFF}`}>{tool === 'template' ? 'Done lining up' : 'Line up'}</button>
                  <button type="button" title="Turn the template" aria-label="Turn the template" onClick={() => commitTemplate({ ...template, r: ((template.r + 90) % 360) as TemplatePlacement['r'] })} className={`${BTN} ${OFF}`}><RotateCw size={15} /></button>
                  <button type="button" onClick={() => commitTemplate({ ...template, ...insideFrame(height) })} className={`${BTN} ${OFF}`} title="Fit the template inside the frame">Fit</button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {failed ? (
        <div className="rounded-md bg-slate-50 px-4 py-12 text-center text-sm text-slate-500">
          The photo couldn&apos;t be loaded.{' '}
          <button type="button" onClick={() => { setFailed(false); setAttempt(a => a + 1); }} className="font-medium text-indigo-600 hover:text-indigo-800">Try again</button>
        </div>
      ) : (
        <div ref={boxRef} className="max-h-[75vh] overflow-auto rounded-md bg-slate-100">
          <div className="relative mx-auto" style={{ width: `calc(min(100%, ${75 / (ratio ?? 0.8)}vh) * ${zoom})` }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed link, can't go through the image optimizer */}
            <img
              key={attempt}
              src={`/api/design-quality/pieces/${pieceId}/photo?try=${attempt}`}
              alt="Design photo"
              draggable={false}
              onLoad={e => setRatio(e.currentTarget.naturalHeight / e.currentTarget.naturalWidth)}
              onError={() => setFailed(true)}
              className={`block w-full select-none ${ratio ? '' : 'min-h-64'}`}
            />
            {!ratio && <div className="absolute inset-0 grid place-items-center text-sm text-slate-500">Loading photo…</div>}
            {ratio && (
              <svg
                ref={svgRef}
                viewBox={`0 0 ${UNITS} ${height}`}
                className="absolute inset-0 h-full w-full"
                style={{ cursor, touchAction: tool === 'move' ? 'auto' : 'none' }}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onCancel}
              >
                <defs>
                  <pattern id={glitterId} width={24} height={24} patternUnits="userSpaceOnUse">
                    <rect width={24} height={24} fill={GLITTER_BASE} />
                    <Flecks />
                  </pattern>
                </defs>
                {!original && template?.on && templateUrl && <TemplateImage placement={template} url={templateUrl} />}
                {!original && showMarkup && items.map((item, i) => (
                  <g key={i} style={{ pointerEvents: tool === 'erase' ? 'all' : 'none', cursor: 'pointer' }}
                    onPointerDown={tool === 'erase' ? () => commitItems(items.filter((_, n) => n !== i)) : undefined}>
                    <Shape item={item} glitterId={glitterId} />
                  </g>
                ))}
                {draft && <Shape item={draft} glitterId={glitterId} />}
                {tool === 'template' && template && (
                  <g>
                    <rect x={template.x} y={template.y} width={template.w} height={template.h} fill="none" stroke="#4f46e5" strokeWidth={3} strokeDasharray="10 8" pointerEvents="none" />
                    {CORNERS.map(c => (
                      <circle key={c} data-corner={c} r={20} fill="#4f46e5" stroke="white" strokeWidth={4} style={{ cursor: c === 'nw' || c === 'se' ? 'nwse-resize' : 'nesw-resize' }}
                        cx={c.endsWith('w') ? template.x : template.x + template.w} cy={c.startsWith('n') ? template.y : template.y + template.h} />
                    ))}
                  </g>
                )}
              </svg>
            )}
            {textAt && (
              <input
                autoFocus
                maxLength={MAX_TEXT}
                placeholder="Type, then Enter"
                aria-label="Text to add"
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') { e.currentTarget.value = ''; e.currentTarget.blur(); }
                }}
                onBlur={e => finishText(e.currentTarget.value)}
                className="absolute w-44 rounded border border-indigo-400 bg-white px-2 py-1 text-sm shadow"
                style={{ left: `${textAt.x / (UNITS / 100)}%`, top: `${(textAt.y / height) * 100}%`, transform: textAt.x > 600 ? 'translateX(-100%)' : undefined, color: color === GLITTER ? GLITTER_BASE : color }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Templates cover the inside of the frame, and photos are cropped to its outside
// edge, so start a frame's width in. Close enough that most need little adjusting.
const FRAME_EDGE = 45;
function insideFrame(height: number) {
  return { x: FRAME_EDGE, y: FRAME_EDGE, w: UNITS - 2 * FRAME_EDGE, h: Math.round(height) - 2 * FRAME_EDGE };
}

/** Moves a template, or resizes it from one corner, by a drag distance. */
function placeTemplate(t: TemplatePlacement, corner: string | null, dx: number, dy: number): TemplatePlacement {
  if (!corner) return { ...t, x: t.x + dx, y: t.y + dy };
  const w = Math.max(MIN_TEMPLATE, corner.endsWith('w') ? t.w - dx : t.w + dx);
  const h = Math.max(MIN_TEMPLATE, corner.startsWith('n') ? t.h - dy : t.h + dy);
  return {
    ...t, w, h,
    x: corner.endsWith('w') ? t.x + t.w - w : t.x,
    y: corner.startsWith('n') ? t.y + t.h - h : t.y,
  };
}

function TemplateImage({ placement, url }: { placement: TemplatePlacement; url: string }) {
  const { transform, width, height } = templateTransform(placement);
  return <image href={url} transform={transform} width={width} height={height} opacity={placement.o} preserveAspectRatio="none" pointerEvents="none" />;
}

const GLITTER_BASE = '#d19a1c';
// x, y, size and colour of each sparkle in a 24 × 24 tile.
const FLECKS: [number, number, number, string][] = [
  [3, 3, 2.2, '#fffbe6'], [9, 2, 1.5, '#8a5a06'], [15, 4, 2, '#ffe27a'], [21, 2.5, 1.6, '#ff9ecb'],
  [6, 8, 1.7, '#ffe27a'], [12, 9, 2.4, '#ffffff'], [18, 9, 1.5, '#8a5a06'], [2.5, 13, 1.5, '#8a5a06'],
  [8, 14, 2, '#ff9ecb'], [15, 15, 1.7, '#ffe27a'], [21, 14, 2.3, '#fffbe6'], [4, 19, 2, '#ffe27a'],
  [10, 20, 1.6, '#fffbe6'], [16, 21, 2, '#8a5a06'], [21, 20, 1.6, '#ffe27a'],
];
function Flecks() {
  return FLECKS.map(([x, y, r, fill]) => <path key={`${x} ${y}`} d={`M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`} fill={fill} />);
}

// Every shape gets a white outline so it reads on dark and light flowers alike.
function Shape({ item, glitterId }: { item: MarkupItem; glitterId: string }) {
  const paint = item.c === GLITTER ? `url(#${glitterId})` : item.c;
  if (item.t === 'text') {
    const end = item.x > 600;
    return (
      <text x={item.x} y={item.y} fill={paint} stroke="white" strokeWidth={7} strokeLinejoin="round" paintOrder="stroke" fontSize={26} fontWeight={700} textAnchor={end ? 'end' : 'start'} dominantBaseline="hanging">
        {wrapText(item.s).map((line, i) => <tspan key={i} x={item.x} dy={i ? 31 : 0}>{line}</tspan>)}
      </text>
    );
  }
  const w = item.w ?? DEFAULT_PEN;
  if (item.t === 'circle') {
    const shape = { cx: (item.x1 + item.x2) / 2, cy: (item.y1 + item.y2) / 2, rx: Math.abs(item.x2 - item.x1) / 2, ry: Math.abs(item.y2 - item.y1) / 2, fill: 'none' };
    return <><ellipse {...shape} stroke="white" strokeWidth={w + 5} /><ellipse {...shape} stroke={paint} strokeWidth={w} /></>;
  }
  const line = { d: shapePath(item), fill: 'none', strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return <><path {...line} stroke="white" strokeWidth={w + 5} /><path {...line} stroke={paint} strokeWidth={w} /></>;
}

function shapePath(item: Extract<MarkupItem, { t: 'pen' | 'arrow' | 'circle' }>): string {
  if (item.t === 'pen') return item.p.reduce((d, n, i) => d + (i === 0 ? `M${n}` : i % 2 ? ` ${n}` : `L${n}`), '');
  const angle = Math.atan2(item.y2 - item.y1, item.x2 - item.x1);
  const size = 18 + 2 * (item.w ?? DEFAULT_PEN);
  const head = (turn: number) => `${item.x2 - size * Math.cos(angle + turn)} ${item.y2 - size * Math.sin(angle + turn)}`;
  return `M${item.x1} ${item.y1}L${item.x2} ${item.y2}M${head(0.5)}L${item.x2} ${item.y2}L${head(-0.5)}`;
}
