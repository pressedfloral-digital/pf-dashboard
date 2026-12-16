'use client';

// My Quality: a designer's own Design Quality scores and feedback, on My
// Dashboard. Laid out for a phone first, since that's where designers read it.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  byWeek, focusLines, fullMarkNotes, missedLines, monthScores, pieceScore, FOCUS_WEEKS, type MyFrame,
} from '@/lib/designQualityMine';
import { RUBRIC_MAX } from '@/lib/designQualityRubric';
import type { Annotations } from '@/lib/designQualityMarkup';
import PhotoMarkup from './PhotoMarkup';

interface QualityData { linked: boolean; frames: MyFrame[]; today: string }
interface QualityState { data: QualityData | null; error: string | null; retry: () => void }

const WEEKS_SHOWN = 4;

export function useMyQuality(memberName: string | null): QualityState {
  const [data, setData] = useState<QualityData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    fetch(`/api/my-dashboard/quality${memberName ? `?${new URLSearchParams({ memberName })}` : ''}`)
      .then(async r => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? 'Request failed');
        if (live) { setData(json); setError(null); }
      })
      .catch(e => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [memberName, attempt]);
  const retry = useCallback(() => { setError(null); setAttempt(a => a + 1); }, []);
  return { data, error, retry };
}

const fmtPct = (n: number) => `${n.toFixed(1)}%`;
const fmtPts = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const fmtWeek = (iso: string) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-xl border border-gray-200 bg-white ${className}`}>{children}</section>;
}

function ScoreTile({ label, pct, before, beforeLabel }: { label: string; pct: number; before: number | null; beforeLabel: string }) {
  const diff = before != null ? Math.round((pct - before) * 10) / 10 : null;
  return (
    <Card className="px-4 py-4 sm:px-5">
      <div className="text-xs font-medium text-gray-500">{label}</div>
      <div className="mt-1 text-3xl font-semibold tabular-nums text-gray-900">{fmtPct(pct)}</div>
      <div className={`mt-1 text-xs ${diff == null || diff === 0 ? 'text-gray-500' : diff > 0 ? 'text-green-700' : 'text-amber-700'}`}>
        {diff == null ? 'Nothing earlier to compare'
          : diff === 0 ? `Same as ${beforeLabel}`
          : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff).toFixed(1)} pts from ${beforeLabel}`}
      </div>
    </Card>
  );
}

// Loaded when opened: the annotated version the grader saved, or the plain photo.
function FramePhoto({ frameId }: { frameId: number }) {
  const [open, setOpen] = useState(false);
  const [photo, setPhoto] = useState<{ annotated: Annotations | null; templateUrl: string | null } | null>(null);
  const [error, setError] = useState(false);
  const load = async () => {
    setError(false);
    try {
      const res = await fetch(`/api/design-quality/pieces/${frameId}`);
      if (!res.ok) throw new Error();
      setPhoto(await res.json());
    } catch {
      setError(true);
    }
  };
  return (
    <div className="space-y-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => { setOpen(!open); if (!open && !photo) load(); }}
        className="min-h-11 w-full rounded-lg border border-gray-300 px-4 text-sm font-medium text-[#703C2E] hover:bg-gray-50 active:bg-gray-100 sm:w-auto"
      >{open ? 'Hide photo' : 'View photo'}</button>
      {open && !photo && !error && <p className="text-sm text-gray-500">Loading photo…</p>}
      {open && error && (
        <p className="text-sm text-red-600">
          The photo couldn&apos;t be loaded.{' '}
          <button type="button" onClick={load} className="min-h-11 font-medium underline">Try again</button>
        </p>
      )}
      {open && photo && <PhotoMarkup pieceId={frameId} value={photo.annotated} savedTemplateUrl={photo.templateUrl} />}
    </div>
  );
}

function Frame({ frame, startOpen }: { frame: MyFrame; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const missed = missedLines(frame);
  const praise = fullMarkNotes(frame);
  const score = pieceScore(frame);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left hover:bg-gray-50 active:bg-gray-100 sm:px-5">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-gray-900">Order #{frame.orderNum}</span>
          {frame.variantTitle && <span className="block break-words text-xs text-gray-500">{frame.variantTitle}</span>}
        </span>
        <span className="shrink-0 text-right tabular-nums">
          <span className="block text-sm font-semibold text-gray-900">{fmtPct((score / RUBRIC_MAX) * 100)}</span>
          <span className="block text-xs text-gray-500">{fmtPts(score)} of {RUBRIC_MAX}</span>
        </span>
        <ChevronDown size={18} aria-hidden className={`shrink-0 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-4 px-4 pb-5 sm:px-5">
          {frame.notes?.trim() && (
            <div className="rounded-lg bg-[#703C2E]/5 px-3 py-2.5">
              <div className="text-xs font-medium text-gray-500">Overall feedback</div>
              <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-gray-800">{frame.notes}</p>
            </div>
          )}
          {missed.length === 0 && <p className="text-sm font-medium text-green-700">Full marks on every line.</p>}
          {missed.length > 0 && (
            <ul className="space-y-3">
              {missed.map(m => (
                <li key={m.text} className="flex gap-3">
                  <span className={`h-6 shrink-0 whitespace-nowrap rounded px-1.5 text-xs font-semibold leading-6 ${m.score > 0 ? 'bg-amber-100 text-amber-800' : 'bg-rose-100 text-rose-800'}`}>
                    {m.score > 0 ? '−½' : '−1'}
                  </span>
                  <div className="min-w-0 text-sm">
                    <p className="text-gray-700">{m.text}</p>
                    {m.note?.trim() && <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-[#703C2E]/40 pl-2.5 text-gray-900">{m.note}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {praise.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-gray-500">Notes on lines with full marks</div>
              {praise.map(p => (
                <div key={p.text} className="text-sm">
                  <p className="text-gray-700">{p.text}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-green-600/40 pl-2.5 text-gray-900">{p.note}</p>
                </div>
              ))}
            </div>
          )}
          <FramePhoto frameId={frame.id} />
        </div>
      )}
    </li>
  );
}

export default function MyQualityTab({ data, error, retry }: QualityState) {
  const [shown, setShown] = useState(WEEKS_SHOWN);
  const weeks = useMemo(() => byWeek(data?.frames ?? []), [data]);
  const focusFrames = useMemo(() => weeks.slice(0, FOCUS_WEEKS).flatMap(w => w.frames), [weeks]);
  const focus = useMemo(() => focusLines(focusFrames), [focusFrames]);

  if (error) {
    return (
      <Card className="space-y-3 px-4 py-6 text-center">
        <p className="text-sm text-gray-600">Your scores couldn&apos;t be loaded.</p>
        <button type="button" onClick={retry} className="min-h-11 rounded-lg border border-gray-300 px-5 text-sm font-medium text-[#703C2E]">Try again</button>
      </Card>
    );
  }
  if (!data) return <p className="py-12 text-center text-sm text-gray-500">Loading your scores…</p>;
  if (!weeks.length) {
    return (
      <Card className="px-4 py-8 text-center text-sm text-gray-600">
        {data.linked
          ? 'No graded frames yet. Your scores and feedback will show up here once a frame has been graded.'
          : 'Your login isn’t linked to your team member name yet. Ask your manager to set it in Team Access.'}
      </Card>
    );
  }

  const month = monthScores(data.frames)!;
  const monthName = new Date(month.month + '-01T12:00:00Z').toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:gap-4">
        <ScoreTile label={`Week of ${fmtWeek(weeks[0].weekOf)}`} pct={weeks[0].pct} before={weeks[1]?.pct ?? null}
          beforeLabel={weeks[1] ? `week of ${fmtWeek(weeks[1].weekOf)}` : ''} />
        <ScoreTile label={`${monthName}${month.month === data.today.slice(0, 7) ? ' so far' : ''}`} pct={month.pct} before={month.previous} beforeLabel="the month before" />
      </div>

      {focus.length > 0 && (
        <Card className="px-4 py-4 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">What to work on</h2>
          <p className="mt-0.5 text-xs text-gray-500">
            Where you lost the most points across your last {focusFrames.length} graded frame{focusFrames.length === 1 ? '' : 's'}
          </p>
          <ul className="mt-3 divide-y divide-gray-100">
            {focus.map(l => (
              <li key={l.key} className="py-3 first:pt-0 last:pb-0">
                <p className="text-sm text-gray-800">{l.text}</p>
                <p className="mt-0.5 text-xs text-gray-500">{l.section} · lost points on {l.frames} of {focusFrames.length} frame{focusFrames.length === 1 ? '' : 's'}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {weeks.slice(0, shown).map((w, i) => (
        <Card key={w.weekOf} className="overflow-hidden">
          <div className="flex items-baseline justify-between gap-3 border-b border-gray-100 px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold text-gray-900">Week of {fmtWeek(w.weekOf)}</h2>
            <span className="text-sm font-semibold tabular-nums text-gray-700">{fmtPct(w.pct)}</span>
          </div>
          <ul className="divide-y divide-gray-100">
            {w.frames.map(f => <Frame key={f.id} frame={f} startOpen={i === 0} />)}
          </ul>
        </Card>
      ))}
      {weeks.length > shown && (
        <button type="button" onClick={() => setShown(s => s + 8)}
          className="min-h-11 w-full rounded-lg border border-gray-300 bg-white text-sm font-medium text-[#703C2E] hover:bg-gray-50">
          Show older weeks
        </button>
      )}
    </div>
  );
}
