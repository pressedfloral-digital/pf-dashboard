'use client';

import { useState, useEffect, useCallback, useRef } from 'react';

// Mess-ups tab on the Resin page — a hand-entered log, grouped under each
// resin team member, of orders that had to be redone: order #, inventory
// used up, and whether it was a "mistake" or a "mess-up". Stored in the
// resin_mess_ups table via /api/resin/mess-ups.

type Kind = 'mistake' | 'mess_up';

interface MessUp {
  id:              number;
  member_id:       string;
  member_name:     string;
  order_number:    string;
  inventory_used:  string;
  kind:            Kind;
  occurred_on:     string;
  created_by_name: string | null;
}

interface Member { id: string; name: string }

// A Katana material/product offered as a suggestion (see /api/katana/inventory-items).
interface InventoryOption { name: string; uom: string; category: string | null }

// One line of "inventory used" while it's being entered.
interface UsedItem { name: string; qty: string; uom: string }

// Stored as plain text so the log reads the same everywhere:
// "Clear resin × 12 oz; Heart mold (Large) × 1 pcs"
function formatUsed(items: UsedItem[]): string {
  return items
    .filter(i => i.name.trim())
    .map(i => {
      const qty = i.qty.trim();
      return qty ? `${i.name.trim()} × ${qty}${i.uom ? ` ${i.uom}` : ''}` : i.name.trim();
    })
    .join('; ');
}

// Katana category whose items are offered in the inventory search.
const RESIN_COMPONENT_CATEGORY = 'Component - Resin';

const KIND_LABEL: Record<Kind, string> = { mistake: 'Mistake', mess_up: 'Mess-up' };
const KIND_STYLE: Record<Kind, string> = {
  mistake: 'bg-amber-50 text-amber-700 border-amber-100',
  mess_up: 'bg-red-50 text-red-700 border-red-100',
};

function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function dayLabel(iso: string): string {
  return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

// Default date for a new entry: today if viewing the current month,
// otherwise the 1st of the month being viewed (so back-filling a past month
// lands in that month).
function defaultDateFor(month: string): string {
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  return todayIso.startsWith(month) ? todayIso : `${month}-01`;
}

export function ResinMessUpsSection({ members }: { members: Member[] }) {
  const [month, setMonth] = useState(currentMonth);
  const [rows, setRows] = useState<MessUp[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/resin/mess-ups?month=${month}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Could not load mess-ups');
      setRows(json.messUps ?? []);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => { load(); }, [load]);

  // Katana items for the inventory picker — loaded once; if Katana isn't
  // set up or is unreachable the field still works as plain typing.
  const [inventoryOptions, setInventoryOptions] = useState<InventoryOption[]>([]);
  useEffect(() => {
    let cancelled = false;
    // Only resin components — the things the resin team actually uses up.
    fetch(`/api/katana/inventory-items?category=${encodeURIComponent(RESIN_COMPONENT_CATEGORY)}`)
      .then(r => r.json())
      .then(json => { if (!cancelled) setInventoryOptions(json.items ?? []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  async function remove(id: number) {
    if (!confirm('Remove this entry?')) return;
    const res = await fetch(`/api/resin/mess-ups?id=${id}`, { method: 'DELETE' });
    if (res.ok) {
      setRows(r => r.filter(x => x.id !== id));
    } else {
      const json = await res.json().catch(() => ({}));
      alert(json.error ?? 'Could not remove that entry');
    }
  }

  // Everyone on the roster, plus anyone with an entry this month who has
  // since left the roster (so their log doesn't vanish).
  const rosterIds = new Set(members.map(m => m.id));
  const formerMembers: Member[] = [];
  for (const r of rows) {
    if (!rosterIds.has(r.member_id) && !formerMembers.some(m => m.id === r.member_id)) {
      formerMembers.push({ id: r.member_id, name: r.member_name });
    }
  }
  const allMembers = [...members, ...formerMembers];

  const mistakes = rows.filter(r => r.kind === 'mistake').length;
  const messUps  = rows.filter(r => r.kind === 'mess_up').length;
  const isCurrentOrFuture = month >= currentMonth();

  return (
    <div className="bg-white border border-slate-100 rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 flex-wrap gap-2">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold text-slate-700">Mess-ups</h3>
          {!loading && !loadError && (
            <span className="text-xs text-slate-400">
              {mistakes} mistake{mistakes === 1 ? '' : 's'} · {messUps} mess-up{messUps === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setMonth(m => shiftMonth(m, -1))}
            className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50"
          >← Prev</button>
          <span className="text-xs text-slate-600 font-medium min-w-[110px] text-center">{monthLabel(month)}</span>
          <button
            onClick={() => setMonth(m => shiftMonth(m, 1))}
            disabled={isCurrentOrFuture}
            className="px-2 py-1 text-xs border border-slate-200 rounded text-slate-600 hover:bg-slate-50 disabled:opacity-30"
          >Next →</button>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10">
          <div className="w-4 h-4 border-2 border-purple-300 border-t-purple-600 rounded-full animate-spin" />
          <span className="ml-3 text-xs text-slate-500">Loading mess-ups…</span>
        </div>
      ) : loadError ? (
        <div className="px-5 py-6 text-xs text-red-600">
          {loadError}
          <button onClick={load} className="ml-2 underline">Try again</button>
        </div>
      ) : allMembers.length === 0 ? (
        <p className="px-5 py-6 text-xs text-slate-500">Add team members to the resin roster to start logging mess-ups.</p>
      ) : (
        <div className="divide-y divide-slate-100">
          {allMembers.map(member => (
            <MemberBlock
              key={member.id}
              member={member}
              former={!rosterIds.has(member.id)}
              rows={rows.filter(r => r.member_id === member.id)}
              defaultDate={defaultDateFor(month)}
              month={month}
              inventoryOptions={inventoryOptions}
              onAdded={row => setRows(r => (row.occurred_on.startsWith(month) ? [row, ...r] : r))}
              onRemove={remove}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function MemberBlock({ member, former, rows, defaultDate, month, inventoryOptions, onAdded, onRemove }: {
  member: Member;
  former: boolean;
  rows: MessUp[];
  defaultDate: string;
  month: string;
  inventoryOptions: InventoryOption[];
  onAdded: (row: MessUp) => void;
  onRemove: (id: number) => void;
}) {
  const [orderNumber, setOrderNumber] = useState('');
  const [usedItems, setUsedItems] = useState<UsedItem[]>([]);
  const [kind, setKind] = useState<Kind>('mistake');
  const [date, setDate] = useState(defaultDate);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Look up the order in Shopify as the number is typed (after a short
  // pause) and show the name on it, so typos are caught before saving.
  const [orderCheck, setOrderCheck] = useState<
    { state: 'idle' } | { state: 'loading' } | { state: 'found'; name: string | null } | { state: 'missing' } | { state: 'error' }
  >({ state: 'idle' });
  useEffect(() => {
    const num = orderNumber.trim().replace(/^#/, '');
    if (!/^\d{3,10}$/.test(num)) { setOrderCheck({ state: 'idle' }); return; }
    setOrderCheck({ state: 'loading' });
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/shopify/order-lookup?order=${num}`, { signal: ctrl.signal })
        .then(r => r.json().then(j => ({ ok: r.ok, j })))
        .then(({ ok, j }) => {
          if (!ok) setOrderCheck({ state: 'error' });
          else if (j.found) setOrderCheck({ state: 'found', name: j.customerName ?? null });
          else setOrderCheck({ state: 'missing' });
        })
        .catch(e => { if ((e as Error).name !== 'AbortError') setOrderCheck({ state: 'error' }); });
    }, 400);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [orderNumber]);

  // Reset the date when the month being viewed changes.
  useEffect(() => { setDate(defaultDate); }, [defaultDate]);

  async function add() {
    if (!orderNumber.trim()) { setError('Enter an order number'); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/resin/mess-ups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          memberId: member.id, memberName: member.name,
          orderNumber, inventoryUsed: formatUsed(usedItems), kind, occurredOn: date,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Could not save');
      onAdded(json.messUp);
      setOrderNumber('');
      setUsedItems([]);
      setKind('mistake');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const inputCls = 'border border-slate-200 rounded px-2 py-1 text-xs text-slate-700 bg-white focus:outline-none focus:ring-1 focus:ring-purple-300';
  const gridCls = 'grid grid-cols-[110px_minmax(0,1fr)_110px_100px_70px] gap-2 items-center';

  return (
    <div className="px-5 py-3">
      <div className="flex items-baseline justify-between mb-2">
        <span className="text-sm font-medium text-slate-700">
          {member.name}
          {former && <span className="ml-2 text-[10px] text-slate-400 font-normal">no longer on roster</span>}
        </span>
        <span className="text-[11px] text-slate-400">{rows.length} in {monthLabel(month).split(' ')[0]}</span>
      </div>

      {rows.length > 0 && (
        <div className="mb-2">
          <div className={`${gridCls} text-[10px] font-medium text-slate-400 pb-1`}>
            <span>Order #</span><span>Inventory used</span><span>Type</span><span>Date</span><span />
          </div>
          {rows.map(r => (
            <div key={r.id} className={`${gridCls} text-xs text-slate-700 py-1 border-t border-slate-50`}>
              <span className="font-medium">#{r.order_number}</span>
              <span className="min-w-0">
                {r.inventory_used
                  ? r.inventory_used.split('; ').map((part, i) => (
                      <span key={i} className="block truncate" title={part}>{part}</span>
                    ))
                  : <span className="text-slate-300">—</span>}
              </span>
              <span>
                <span className={`inline-block text-[11px] border rounded px-2 py-px ${KIND_STYLE[r.kind]}`}>{KIND_LABEL[r.kind]}</span>
              </span>
              <span className="text-slate-500" title={r.created_by_name ? `Logged by ${r.created_by_name}` : undefined}>{dayLabel(r.occurred_on)}</span>
              <button onClick={() => onRemove(r.id)} className="text-[11px] text-slate-400 hover:text-red-600 text-right">Remove</button>
            </div>
          ))}
        </div>
      )}

      {!former && (
        <>
          <form
            className="grid grid-cols-[110px_minmax(0,1fr)_110px_100px_70px] gap-2 items-start"
            onSubmit={e => { e.preventDefault(); add(); }}
          >
            <div className="min-w-0">
              <input
                aria-label={`Order number for ${member.name}`}
                placeholder="Order #"
                value={orderNumber}
                onChange={e => { setOrderNumber(e.target.value); setError(null); }}
                className={`${inputCls} w-full`}
              />
              {orderCheck.state === 'loading' && <p className="mt-0.5 text-[10px] text-slate-400">Checking…</p>}
              {orderCheck.state === 'found' && (
                <p className="mt-0.5 text-[10px] text-emerald-700 truncate" title={orderCheck.name ?? undefined}>
                  ✓ {orderCheck.name ?? 'Order found'}
                </p>
              )}
              {orderCheck.state === 'missing' && <p className="mt-0.5 text-[10px] text-amber-700">No order with this #</p>}
              {orderCheck.state === 'error' && <p className="mt-0.5 text-[10px] text-slate-400">Couldn&apos;t check order</p>}
            </div>
            <InventoryPicker
              memberName={member.name}
              options={inventoryOptions}
              items={usedItems}
              onChange={setUsedItems}
              inputCls={inputCls}
            />
            <select
              aria-label={`Mistake or mess-up for ${member.name}`}
              value={kind}
              onChange={e => setKind(e.target.value as Kind)}
              className={inputCls}
            >
              <option value="mistake">Mistake</option>
              <option value="mess_up">Mess-up</option>
            </select>
            <input
              type="date"
              aria-label={`Date for ${member.name}`}
              value={date}
              onChange={e => setDate(e.target.value)}
              className={inputCls}
            />
            <button
              type="submit"
              disabled={saving}
              className="text-xs border border-purple-200 text-purple-700 rounded px-2 py-1 hover:bg-purple-50 disabled:opacity-50"
            >{saving ? 'Saving…' : 'Add'}</button>
            <UsedItemsList items={usedItems} onChange={setUsedItems} />
          </form>
          {error && <p className="text-[11px] text-red-600 mt-1">{error}</p>}
        </>
      )}
    </div>
  );
}

// Type to search Katana items; pick one (click, or arrow keys + Enter) to add
// it with a quantity. Anything not in Katana can still be typed and added
// with Enter. Each added item shows as its own line with a quantity box.
function InventoryPicker({ memberName, options, items, onChange, inputCls }: {
  memberName: string;
  options: InventoryOption[];
  items: UsedItem[];
  onChange: (items: UsedItem[]) => void;
  inputCls: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const matches = q
    ? options.filter(o => {
        const hay = o.name.toLowerCase();
        return words.every(w => hay.includes(w));
      })
      // Best matches first: names that start with what was typed, then
      // shorter (less specific) names, so "locket" finds "Locket (…)"
      // before the many longer "Birth Flower Locket (…)" variants.
      .map(o => {
        const n = o.name.toLowerCase();
        return { o, rank: n.startsWith(q) ? 0 : n.startsWith(words[0]) ? 1 : 2 };
      })
      .sort((a, b) => a.rank - b.rank || a.o.name.length - b.o.name.length || a.o.name.localeCompare(b.o.name))
      .map(x => x.o)
      .slice(0, 8)
    : [];

  function addItem(name: string, uom: string) {
    const clean = name.trim();
    if (!clean) return;
    if (!items.some(i => i.name.toLowerCase() === clean.toLowerCase())) {
      onChange([...items, { name: clean, qty: '1', uom }]);
    }
    setQuery('');
    setOpen(false);
    setHighlight(0);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && matches.length) {
      e.preventDefault(); setOpen(true); setHighlight(h => Math.min(h + 1, matches.length - 1));
    } else if (e.key === 'ArrowUp' && matches.length) {
      e.preventDefault(); setHighlight(h => Math.max(h - 1, 0));
    } else if (e.key === 'Enter' && query.trim()) {
      // Enter adds the item instead of submitting the whole entry.
      e.preventDefault();
      const pick = open && matches[highlight];
      if (pick) addItem(pick.name, pick.uom);
      else addItem(query, '');
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div ref={wrapRef} className="relative min-w-0">
      <input
        aria-label={`Inventory used for ${memberName}`}
        placeholder={items.length ? 'Add another item…' : options.length ? 'Search resin components…' : 'Inventory used'}
        value={query}
        onChange={e => { setQuery(e.target.value); setOpen(true); setHighlight(0); }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className={`${inputCls} w-full`}
        autoComplete="off"
      />
      {open && matches.length > 0 && (
        <ul role="listbox" className="absolute z-20 left-0 right-0 mt-1 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded shadow-md text-xs">
          {matches.map((o, i) => (
            <li
              key={o.name}
              role="option"
              aria-selected={i === highlight}
              onMouseDown={e => { e.preventDefault(); addItem(o.name, o.uom); }}
              onMouseEnter={() => setHighlight(i)}
              className={`px-2 py-1.5 cursor-pointer flex justify-between gap-2 ${i === highlight ? 'bg-purple-50 text-purple-800' : 'text-slate-700'}`}
            >
              <span className="truncate">{o.name}</span>
              <span className="text-[10px] text-slate-400 shrink-0">{o.category ?? ''}{o.uom ? ` · ${o.uom}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
      {open && q && matches.length === 0 && options.length > 0 && (
        <div className="absolute z-20 left-0 right-0 mt-1 bg-white border border-slate-200 rounded shadow-md text-[11px] text-slate-500 px-2 py-1.5">
          Not in Katana. Press Enter to add it anyway.
        </div>
      )}
    </div>
  );
}

// The items picked for an entry, each with its own quantity — shown on a
// full-width line under the form so long Katana names have room.
function UsedItemsList({ items, onChange }: { items: UsedItem[]; onChange: (items: UsedItem[]) => void }) {
  if (items.length === 0) return null;
  return (
    <div className="col-start-2 col-span-4 flex flex-wrap gap-1.5">
      {items.map((it, idx) => (
        <div key={it.name} className="flex items-center gap-1 text-[11px] text-slate-700 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5">
          <span className="max-w-[260px] truncate" title={it.name}>{it.name}</span>
          <input
            aria-label={`Quantity of ${it.name}`}
            type="number" min="0" step="any"
            value={it.qty}
            onChange={e => onChange(items.map((x, j) => (j === idx ? { ...x, qty: e.target.value } : x)))}
            className="w-12 border border-slate-200 rounded px-1 py-px text-center text-[11px] bg-white"
          />
          {it.uom && <span className="text-slate-400">{it.uom}</span>}
          <button
            type="button"
            aria-label={`Remove ${it.name}`}
            onClick={() => onChange(items.filter((_, j) => j !== idx))}
            className="text-slate-400 hover:text-red-600 px-0.5"
          >×</button>
        </div>
      ))}
    </div>
  );
}
