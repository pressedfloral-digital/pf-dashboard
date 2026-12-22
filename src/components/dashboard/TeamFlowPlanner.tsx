'use client';

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type MouseEvent } from 'react';
import { PRESERVATION_WEEKS } from '@/lib/designTurnaround';
import { getWeekLabel, isoMonday } from '@/lib/weekDates';
import {
  FLOW_FIRST_PLANNED, FLOW_GOAL_WEEKS, FLOW_TEAMS, flowGoals, flowTurnarounds, noEdits, recommendFlow, runFlow,
  type FlowEdits, type FlowInputs, type FlowLane, type FlowTeam, type FlowTurnaround,
} from '@/lib/teamFlow';

// A what-if view of Design and Fulfillment: change what a team can do in any
// week and see the effect. Starts from the live schedule and never saves to it;
// changes stay in this browser.

type Location = 'Utah' | 'Georgia';
// Keyed by the week's Monday, not its offset, so a change stays on its week as time passes.
type SavedEdits = Record<FlowTeam, Record<string, number>>;
interface Saved { weeks: number; edits: Record<Location, SavedEdits> }

const STORAGE_KEY = 'pf-team-flow-planner-v1';
const SPANS = [[14, '3 months'], [27, '6 months'], [40, '9 months']] as const;
const TEAM = {
  design: { name: 'Design', sub: 'Dried 8 weeks, waiting to be designed', turnaround: 'Weeks from received to designed', color: '#c77700' },
  ff: { name: 'Fulfillment', sub: 'Designed, waiting to be fulfilled', turnaround: 'Weeks from designed to fulfilled', color: '#3d5fc4' },
} as const;

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const weeksLabel = (v: number | null) => v === null ? 'over a year' : v === 0 ? 'under 1 wk' : `${v} ${v === 1 ? 'wk' : 'wks'}`;
const countWeeks = (n: number) => `${n} ${n === 1 ? 'week' : 'weeks'}`;
const emptyEdits = (): SavedEdits => ({ design: {}, ff: {} });

function loadSaved(): Saved {
  const saved: Saved = { weeks: 27, edits: { Utah: emptyEdits(), Georgia: emptyEdits() } };
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<Saved> | null;
    if (SPANS.some(([n]) => n === stored?.weeks)) saved.weeks = stored!.weeks!;
    const thisWeek = isoMonday(0);
    for (const loc of ['Utah', 'Georgia'] as const) for (const t of FLOW_TEAMS) {
      for (const [week, v] of Object.entries(stored?.edits?.[loc]?.[t] ?? {})) {
        if (week >= thisWeek && Number.isFinite(v)) saved.edits[loc][t][week] = v;
      }
    }
  } catch { /* nothing usable saved */ }
  return saved;
}

function toOffsets(edits: SavedEdits): FlowEdits {
  const result = noEdits();
  // Recommendations run past the visible weeks, so look well beyond them.
  for (let w = 0; w < 104; w++) {
    const week = isoMonday(w);
    for (const t of FLOW_TEAMS) if (edits[t][week] !== undefined) result[t][w] = edits[t][week];
  }
  return result;
}
function toWeeks(edits: FlowEdits): SavedEdits {
  const result = emptyEdits();
  for (const t of FLOW_TEAMS) for (const [w, v] of Object.entries(edits[t])) result[t][isoMonday(Number(w))] = v;
  return result;
}

export function TeamFlowPlanner({ location, inputs }: { location: Location; inputs: FlowInputs | null }) {
  const [saved, setSaved] = useState<Saved>(loadSaved);
  // Undo history, kept per location so undoing never changes the one you can't see.
  const [past, setPast] = useState<Record<Location, SavedEdits[]>>({ Utah: [], Georgia: [] });
  const [selected, setSelected] = useState(FLOW_FIRST_PLANNED);
  const [hover, setHover] = useState<number | null>(null);
  const [message, setMessage] = useState<{ location: Location; text: string } | null>(null);
  const weeks = saved.weeks;
  const mine = saved.edits[location];

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch { /* storage blocked */ }
  }, [saved]);

  const edits = useMemo(() => toOffsets(mine), [mine]);
  const plan = useMemo(() => inputs && {
    lanes: runFlow(inputs, edits), turnarounds: flowTurnarounds(inputs, edits), goals: flowGoals(inputs, edits, weeks),
  }, [inputs, edits, weeks]);
  const schedule = useMemo(() => inputs && {
    lanes: runFlow(inputs, noEdits()), turnarounds: flowTurnarounds(inputs, noEdits()), goals: flowGoals(inputs, noEdits(), weeks),
  }, [inputs, weeks]);

  if (!inputs || !plan || !schedule) {
    return (
      <div className="bg-white border border-slate-100 rounded-xl py-16 text-center text-sm text-slate-500" role="status">
        Loading {location}&apos;s live schedule and queue… If this doesn&apos;t clear, refresh the page.
      </div>
    );
  }

  const changed = FLOW_TEAMS.some(t => Object.keys(mine[t]).length > 0);
  const setMine = (next: SavedEdits) => setSaved(s => ({ ...s, edits: { ...s.edits, [location]: next } }));
  const remember = () => setPast(p => ({ ...p, [location]: [...p[location].slice(-99), mine] }));
  // Number sets those weeks; null puts them back to the schedule.
  function setRange(team: FlowTeam, from: number, to: number, value: number | null) {
    const next = { ...mine[team] };
    for (let w = from; w <= to; w++) {
      if (value === null) delete next[isoMonday(w)];
      else next[isoMonday(w)] = Math.max(0, Math.min(9999, Math.round(value)));
    }
    setMine({ ...mine, [team]: next });
  }
  function recommend() {
    remember();
    setMine(toWeeks(recommendFlow(inputs!, edits)));
    setMessage({ location, text: `Recommended output filled in for ${location}, from the week of ${getWeekLabel(FLOW_FIRST_PLANNED)}. Change any week, or undo.` });
  }
  function undo() {
    const last = past[location].at(-1);
    if (!last) return;
    setMine(last);
    setPast(p => ({ ...p, [location]: p[location].slice(0, -1) }));
    setMessage(null);
  }
  async function copyTables() {
    const columns = FLOW_TEAMS.flatMap(t => ['In', 'Can do', 'Out', 'Waiting', 'Turnaround weeks'].map(c => `${TEAM[t].name} ${c}`));
    const rows = Array.from({ length: weeks }, (_, w) => [location, getWeekLabel(w), ...FLOW_TEAMS.flatMap(t => {
      const l = plan!.lanes[t];
      return [l.in[w], l.capacity[w], l.out[w], l.waiting[w], plan!.turnarounds[t][w].shown ?? ''];
    })]);
    try {
      await navigator.clipboard.writeText([['Location', 'Week of', ...columns], ...rows].map(r => r.join('\t')).join('\n'));
      setMessage({ location, text: 'Copied. Paste it into any spreadsheet.' });
    } catch { setMessage({ location, text: 'Copying was blocked by this browser.' }); }
  }

  const button = 'px-3 py-2 text-sm font-medium rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-default transition-colors';
  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-100 rounded-xl p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-800">Team flow planner: {location}</h2>
          <p className="text-sm text-slate-500 mt-1 max-w-3xl">
            Starts from the live schedule. Change any &quot;Can do&quot; number to see what happens; Design changes carry into Fulfillment. Nothing here changes the real schedule.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-slate-200 overflow-hidden text-sm" role="group" aria-label="How far ahead">
            {SPANS.map(([n, label]) => (
              <button key={n} aria-pressed={weeks === n}
                onClick={() => { setSaved(s => ({ ...s, weeks: n })); setSelected(w => Math.min(w, n - 1)); }}
                className={`px-3 py-2 transition-colors ${weeks === n ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>
                {label}
              </button>
            ))}
          </div>
          <button onClick={recommend} className="px-4 py-2 text-sm font-medium rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 transition-colors">Recommend output</button>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <button onClick={undo} disabled={!past[location].length} className={button}>Undo</button>
            <button onClick={() => { remember(); setMine(emptyEdits()); setMessage(null); }} disabled={!changed} className={button}>Back to schedule</button>
            <button onClick={copyTables} className={button}>Copy tables</button>
          </div>
        </div>
        <p role="status" className="text-xs text-slate-500 empty:hidden">{message?.location === location ? message.text : ''}</p>
        <Goals goals={plan.goals} schedule={changed ? schedule.goals : null} />
      </div>

      {FLOW_TEAMS.map(team => (
        <Lane key={team} team={team} weeks={weeks} now={inputs.start[team]}
          lane={plan.lanes[team]} base={schedule.lanes[team]}
          turnaround={plan.turnarounds[team]} baseTurnaround={schedule.turnarounds[team]}
          edited={edits[team]} selected={selected} hover={hover} onSelect={setSelected} onHover={setHover}
          onRemember={remember} onSet={(from, to, value) => setRange(team, from, to, value)} />
      ))}

      <div className="text-xs text-slate-500 space-y-2 max-w-4xl px-1">
        <p><b>In</b> is work arriving that week. <b>Can do</b> is what the schedule can produce; for this week, it leaves out anything already logged. <b>Out</b> is what gets finished: everything the team can do, unless it runs out of work. <b>Waiting</b> is what&apos;s left at the end of the week. Outlined numbers are ones you changed; they stay as you set them if the schedule changes.</p>
        <p>Work reaches Design 8 weeks after the bouquet arrives, using logged counts where they exist and the Queue &amp; Turnaround estimates after that. A job can be fulfilled the week it&apos;s designed. One bouquet counts as one job.</p>
        <p><b>Turnaround</b> works like Queue &amp; Turnaround. Under 8 weeks means Design is staffed to go faster than bouquets dry; the real finish is in brackets.</p>
        <p><b>Recommend output</b> puts steady staffing first: the most gradual weekly output that still gets every bouquet fulfilled within {FLOW_GOAL_WEEKS} weeks of being received and keeps about half a week of work waiting for each team. It leaves this week and next alone, and doesn&apos;t check whether you have the staff.</p>
        <p>Your changes are remembered in this browser only.</p>
      </div>
    </div>
  );
}

type GoalSummary = ReturnType<typeof flowGoals>;
function Goals({ goals: g, schedule: s }: { goals: GoalSummary; schedule: GoalSummary | null }) {
  const span = (x: GoalSummary) => x.fastest === null ? 'over a year' : `${x.fastest} to ${x.slowest ?? 'over 52'} weeks`;
  const short = g.shortWeeks.design + g.shortWeeks.ff > 0;
  const items = [
    {
      title: `${span(g)}, received to fulfilled`, bad: g.lateWeeks > 0,
      detail: (g.lateWeeks ? `${countWeeks(g.lateWeeks)} of bouquets ${g.lateWeeks === 1 ? 'goes' : 'go'} past ${FLOW_GOAL_WEEKS}.` : `All within ${FLOW_GOAL_WEEKS}.`)
        + (g.fasterThanDrying ? ` Design is staffed for under ${PRESERVATION_WEEKS} in ${countWeeks(g.fasterThanDrying)}.` : '')
        + (s ? ` Schedule: ${span(s)}.` : ''),
    },
    {
      title: `Design ${g.range.design.map(fmt).join(' to ')} a week, Fulfillment ${g.range.ff.map(fmt).join(' to ')}`, bad: false,
      detail: `Largest change from one week to the next: ${fmt(g.biggestChange.design)} and ${fmt(g.biggestChange.ff)}.`
        + (s ? ` Schedule: ${fmt(s.biggestChange.design)} and ${fmt(s.biggestChange.ff)}.` : ''),
    },
    {
      title: short ? 'Short of work some weeks' : 'Work available every week', bad: short,
      detail: (short ? `Design ${countWeeks(g.shortWeeks.design)}, Fulfillment ${countWeeks(g.shortWeeks.ff)}.` : 'Neither team runs out.')
        + (s ? ` On the schedule: Design ${countWeeks(s.shortWeeks.design)}, Fulfillment ${countWeeks(s.shortWeeks.ff)}.` : ''),
    },
  ];
  return (
    <div className="grid gap-4 md:grid-cols-3 border-t border-slate-100 pt-4">
      {items.map((item, i) => (
        <div key={i}>
          <div className={`text-sm font-semibold ${item.bad ? 'text-rose-700' : 'text-slate-800'}`}>{item.title}</div>
          <div className="text-xs text-slate-500 mt-0.5">{item.detail}</div>
        </div>
      ))}
    </div>
  );
}

interface LaneProps {
  team: FlowTeam; weeks: number; now: number;
  lane: FlowLane; base: FlowLane; turnaround: FlowTurnaround[]; baseTurnaround: FlowTurnaround[];
  edited: Record<number, number>; selected: number; hover: number | null;
  onSelect: (w: number) => void; onHover: (w: number | null) => void;
  onRemember: () => void; onSet: (from: number, to: number, value: number | null) => void;
}

function Lane(p: LaneProps) {
  const { team, weeks, now, lane, turnaround, selected } = p;
  const { name, sub, color } = TEAM[team];
  const [bulkOpen, setBulkOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const waiting = lane.waiting.slice(0, weeks);
  const peak = Math.max(now, ...waiting), peakWeek = waiting.indexOf(peak), end = waiting[weeks - 1];
  const w = Math.min(p.hover ?? selected, weeks - 1), t = turnaround[w];

  // Bring a week into view in the table without moving the page.
  function reveal(week: number) {
    const el = box.current, row = el?.querySelector<HTMLElement>(`[data-row="${week}"]`);
    if (el && row) el.scrollTop = row.offsetTop - el.clientHeight / 2;
  }
  const caughtUp = waiting.findIndex((v, i) => i > 0 && v === 0);
  const growing = caughtUp < 0 && end > now;
  const spare = lane.capacity.slice(0, weeks).map((c, i) => c - lane.out[i]), firstSpare = spare.findIndex(v => v > 0);
  const summary = (caughtUp >= 0 ? `Caught up the week of ${getWeekLabel(caughtUp)}.${end > 0 ? ` Then ${fmt(end)} waiting again by the end.` : ''}`
    : growing ? `Still growing: ${fmt(end - now)} more waiting than now.` : 'Has work waiting every week.')
    + (firstSpare >= 0 ? ` Runs short of work from ${getWeekLabel(firstSpare)}, with room for ${fmt(spare.reduce((s, v) => s + v, 0))} more.` : '');

  return (
    <section className="bg-white border border-slate-100 rounded-xl p-5" aria-label={name}>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3 mb-4">
        <div>
          <h3 className="text-base font-semibold text-slate-800 flex items-center gap-2">
            <span className="w-3 h-3 rounded-full" style={{ background: color }} />{name}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">{sub}</p>
        </div>
        {([[now, 'now'], [peak, peak === now ? 'peak, now' : `peak, ${getWeekLabel(peakWeek)}`], [end, `on ${getWeekLabel(weeks - 1)}`]] as const).map(([v, label], i) => (
          <div key={i}>
            <div className="text-xl font-bold text-slate-800 tabular-nums leading-tight">{fmt(v)}</div>
            <div className="text-xs text-slate-500">{label}</div>
          </div>
        ))}
        <p className={`flex-1 basis-64 text-sm font-medium ${growing ? 'text-rose-700' : 'text-slate-600'}`}>{summary}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[390px_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs text-slate-500">Type in any week</span>
            <button onClick={() => setBulkOpen(o => !o)} aria-expanded={bulkOpen}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50">Bulk update</button>
          </div>
          {bulkOpen && (
            <BulkForm key={weeks} weeks={weeks} start={selected} value={lane.capacity[selected]}
              onApply={(from, to, value) => { p.onRemember(); p.onSet(from, to, value); p.onSelect(from); reveal(from); }} />
          )}
          <div ref={box} className="relative overflow-auto h-[440px] border-y border-slate-200">
            <table className="w-full text-sm tabular-nums">
              <thead>
                <tr className="text-xs text-slate-500">
                  {['Week of', 'In', 'Can do', 'Out', 'Waiting'].map((h, i) => (
                    <th key={h} className={`sticky top-0 z-10 bg-white px-2 py-2 font-medium border-b-2 ${i ? 'text-right' : 'text-left'}`} style={{ borderColor: color }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {waiting.map((v, i) => (
                  <tr key={i} data-row={i} className={`border-b border-slate-100 ${i === selected ? 'bg-indigo-50' : ''}`}>
                    <td className="px-2 py-1 whitespace-nowrap text-slate-600">{getWeekLabel(i)}</td>
                    <td className="px-2 py-1 text-right text-slate-600">{fmt(lane.in[i])}</td>
                    <td className="px-2 py-1 text-right">
                      <CapacityCell id={`flow-${team}-${i}`} label={`${name} can do, week of ${getWeekLabel(i)}`} value={lane.capacity[i]}
                        color={p.edited[i] !== undefined ? color : null}
                        onFocus={() => p.onSelect(i)} onFirstChange={p.onRemember} onChange={value => p.onSet(i, i, value)}
                        onMove={step => document.getElementById(`flow-${team}-${i + step}`)?.focus()} />
                    </td>
                    <td className="px-2 py-1 text-right text-slate-600">{fmt(lane.out[i])}</td>
                    <td className="px-2 py-1 text-right font-semibold text-slate-800">{fmt(v)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 tabular-nums mb-2 min-h-8">
            <b className="text-slate-800">Week of {getWeekLabel(w)}</b>
            {([['In', lane.in[w]], ['Out', lane.out[w]], ['Waiting', lane.waiting[w]]] as const).map(([k, v]) => (
              <span key={k}>{k} <b className="text-slate-700">{fmt(v)}</b></span>
            ))}
            {spare[w] > 0 && <span>Room for <b className="text-slate-700">{fmt(spare[w])}</b> more</span>}
            <span>Turnaround <b className="text-slate-700">{weeksLabel(t.shown)}</b>
              {t.shown !== t.real && <span className={(t.real ?? 99) > PRESERVATION_WEEKS ? 'text-rose-700' : ''}> (really {weeksLabel(t.real)})</span>}
            </span>
          </div>
          <FlowChart {...p} onPick={week => { p.onSelect(week); reveal(week); }} />
        </div>
      </div>
    </section>
  );
}

// Holds what's being typed, so clearing the box to type a new number works.
function CapacityCell({ id, label, value, color, onFocus, onFirstChange, onChange, onMove }: {
  id: string; label: string; value: number; color: string | null;
  onFocus: () => void; onFirstChange: () => void; onChange: (v: number) => void; onMove: (step: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef(false);
  // Undo and bulk changes win over what was typed earlier.
  const text = draft !== null && (draft === '' || Number(draft) === value) ? draft : value;
  return (
    <input id={id} type="number" min={0} inputMode="numeric" aria-label={label} value={text}
      onFocus={e => { typed.current = false; onFocus(); e.target.select(); }}
      onChange={e => {
        setDraft(e.target.value);
        if (e.target.value === '' || !Number.isFinite(Number(e.target.value))) return;
        if (!typed.current) { typed.current = true; onFirstChange(); }
        onChange(Number(e.target.value));
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); onMove(e.shiftKey ? -1 : 1); } }}
      className="w-16 rounded-md border bg-white px-1.5 py-1 text-right text-sm font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-300"
      style={{ borderColor: color ?? '#e2e8f0', boxShadow: color ? `inset 0 0 0 1px ${color}` : undefined }} />
  );
}

function BulkForm({ weeks, start, value, onApply }: { weeks: number; start: number; value: number; onApply: (from: number, to: number, value: number | null) => void }) {
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(weeks - 1);
  const [amount, setAmount] = useState(String(value));
  const apply = (v: number | null) => onApply(Math.min(from, to), Math.max(from, to), v);
  const field = 'mt-1 w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-sm text-slate-800';
  return (
    <form className="bg-slate-50 rounded-lg p-3 mb-2 grid grid-cols-3 gap-2 text-xs font-medium text-slate-600"
      onSubmit={e => { e.preventDefault(); if (amount !== '') apply(Number(amount)); }}>
      {([['From', from, setFrom], ['Through', to, setTo]] as const).map(([label, v, set]) => (
        <label key={label}>{label}
          <select value={v} onChange={e => set(Number(e.target.value))} className={field}>
            {Array.from({ length: weeks }, (_, w) => <option key={w} value={w}>{getWeekLabel(w)}</option>)}
          </select>
        </label>
      ))}
      <label>Can do a week
        <input type="number" min={0} required inputMode="numeric" value={amount} onChange={e => setAmount(e.target.value)} className={field} />
      </label>
      <div className="col-span-3 flex gap-2">
        <button className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">Update weeks</button>
        <button type="button" onClick={() => apply(null)} className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50">Use schedule</button>
      </div>
    </form>
  );
}

function niceMax(v: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.max(v, 10)));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(k => k * p).find(k => k >= v) ?? v;
}

const HEIGHT = 440, LEFT = 44, RIGHT = 8;
const GRID = '#e2e8f0', INK = '#1e293b', MUTED = '#64748b', BAD = '#be123c';

// Three stacked charts on one timeline: work waiting, weekly flow, turnaround.
function FlowChart({ team, weeks, lane, base, turnaround, baseTurnaround, selected, hover, onHover, onPick }: LaneProps & { onPick: (w: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const { name, color, turnaround: turnaroundTitle } = TEAM[team];
  const step = (width - LEFT - RIGHT) / weeks, x = (w: number) => LEFT + step * (w + 0.5);
  const cut = <T,>(values: T[]) => values.slice(0, weeks);
  const room = HEIGHT - 24 - 24 - 68;
  const y0 = 24, y1 = Math.round(y0 + room * 0.4), z0 = y1 + 34, z1 = Math.round(z0 + room * 0.28), u0 = z1 + 34, u1 = HEIGHT - 24;
  const scale = (top: number, bottom: number, max: number) => (v: number) => bottom - (bottom - top) * v / max;
  const waitMax = niceMax(Math.max(...cut(lane.waiting), ...cut(base.waiting)));
  const flowMax = niceMax(Math.max(...cut(lane.in), ...cut(lane.capacity)));
  const shown = cut(turnaround).map(t => t.shown), baseShown = cut(baseTurnaround).map(t => t.shown);
  // Weeks where Design has staff to spare, yet bouquets still wait longer than drying takes.
  const reallyLate = cut(turnaround).flatMap((t, w) => t.shown !== t.real && t.real !== null && t.real > PRESERVATION_WEEKS ? [[w, t.real] as const] : []);
  const turnMax = Math.max(4, 2 * Math.ceil(Math.max(...[...shown, ...baseShown, ...reallyLate.map(([, v]) => v)].map(v => v ?? 0)) / 2));
  const y = scale(y0, y1, waitMax), z = scale(z0, z1, flowMax), u = scale(u0, u1, turnMax);
  const path = (values: (number | null)[], f: (v: number) => number) =>
    values.map((v, w) => v === null ? '' : `${w && values[w - 1] !== null ? 'L' : 'M'}${x(w).toFixed(1)},${f(v).toFixed(1)}`).join('');
  const waiting = cut(lane.waiting), waitingChanged = waiting.some((v, w) => v !== base.waiting[w]);
  const current = hover ?? selected, bar = Math.max(2, Math.min(24, step - 2)), every = Math.ceil(64 / step);
  const weekAt = (e: PointerEvent | MouseEvent) =>
    Math.max(0, Math.min(weeks - 1, Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - LEFT) / step)));
  const grid = (f: (v: number) => number, max: number) => [0, 0.5, 1].map(k => (
    <g key={k}>
      <line x1={LEFT} x2={width - RIGHT} y1={f(max * k)} y2={f(max * k)} stroke={GRID} />
      <text x={LEFT - 7} y={f(max * k) + 4} textAnchor="end">{fmt(max * k)}</text>
    </g>
  ));
  const dashed = { fill: 'none', stroke: INK, strokeWidth: 1.5, strokeDasharray: '4 4' };

  return (
    <div ref={box}>
      <svg width={width} height={HEIGHT} role="img" className="block max-w-full cursor-pointer touch-pan-y text-[11px]" fill={MUTED}
        aria-label={`${name}: work waiting, in and out, and turnaround by week, ${getWeekLabel(0)} to ${getWeekLabel(weeks - 1)}. The table has the same numbers.`}
        onPointerMove={e => { if (e.pointerType !== 'touch') onHover(weekAt(e)); }} onPointerLeave={() => onHover(null)} onClick={e => onPick(weekAt(e))}>
        {current < weeks && <rect x={x(current) - step / 2} y={y0 - 4} width={step} height={u1 - y0 + 4} fill="#eef2ff" />}
        {grid(y, waitMax)}{grid(z, flowMax)}{grid(u, turnMax)}
        <path d={`${path(waiting, y)}L${x(weeks - 1)},${y1}L${x(0)},${y1}Z`} fill={color} opacity={0.18} />
        {waitingChanged && <path d={path(cut(base.waiting), y)} {...dashed} />}
        <path d={path(waiting, y)} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
        {cut(lane.out).map((v, w) => <rect key={w} x={x(w) - bar / 2} y={z(v)} width={bar} height={Math.max(0, z1 - z(v))} rx={2} fill={color} />)}
        <path d={path(cut(lane.in), z)} fill="none" stroke={INK} strokeWidth={2} strokeLinejoin="round" />
        {team === 'design' && turnMax > PRESERVATION_WEEKS && <>
          <line x1={LEFT} x2={width - RIGHT} y1={u(PRESERVATION_WEEKS)} y2={u(PRESERVATION_WEEKS)} stroke={MUTED} strokeWidth={2} strokeDasharray="1 4" strokeLinecap="round" />
          <text x={LEFT + 4} y={u(PRESERVATION_WEEKS) + 14}>8 weeks drying</text>
        </>}
        {shown.some((v, w) => v !== baseShown[w]) && <path d={path(baseShown, u)} {...dashed} />}
        <path d={path(shown, u)} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
        {reallyLate.map(([w, v]) => <circle key={w} cx={x(w)} cy={u(v)} r={3} fill={BAD} />)}
        <g fill={INK} fontWeight={600}>
          <text x={LEFT} y={13}>Waiting at end of week{waitingChanged ? ' (dashed: schedule)' : ''}</text>
          <text x={LEFT} y={z0 - 11}>Out (bars) and in (line), jobs a week</text>
          <text x={LEFT} y={u0 - 11}>{turnaroundTitle}{reallyLate.length ? ' (red: real wait)' : ''}</text>
        </g>
        {waiting.map((_, w) => w % every === 0 && x(w) + 22 < width && <text key={w} x={x(w)} y={HEIGHT - 6} textAnchor="middle">{getWeekLabel(w)}</text>)}
      </svg>
    </div>
  );
}
