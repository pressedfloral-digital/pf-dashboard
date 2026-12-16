'use client';

// "Send to designers" on the grading page: each designer gets their week's
// score and feedback as a Slack direct message, once all their frames are graded.

import { useCallback, useEffect, useRef, useState } from 'react';

interface Row {
  id: number;
  name: string;
  total: number;
  graded: number;
  slackUserId: string | null;
  slackName: string | null;
  suggestedUserId: string | null;
  send: { status: 'sending' | 'sent' | 'unknown'; at: string; by: string | null; changed: boolean } | null;
}
interface State { connected: boolean; onlyLocation?: string | null; users: { id: string; name: string }[]; designers: Row[] }

const URL = '/api/design-quality/slack';
const complete = (r: Row) => r.total > 0 && r.graded === r.total;
const ready = (r: Row) => complete(r) && !!r.slackUserId && !r.send;

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(url, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
  return json as T;
}

export default function SendToDesigners({ weekOf, weekLabel, onClose }: { weekOf: string; weekLabel: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await request<State>(`${URL}?week=${weekOf}`);
      setState(next);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [weekOf]);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  useEffect(() => { load(); }, [load]);

  const match = async (r: Row, slackUserId: string | null) => {
    setBusy('Saving…');
    setRowErrors({});
    try {
      await request(URL, 'PUT', { designerId: r.id, slackUserId });
    } catch (e) {
      setRowErrors(prev => ({ ...prev, [r.id]: (e as Error).message }));
    }
    await load();
    setBusy(null);
  };

  // One at a time, so a problem with one person doesn't hold up the rest.
  const send = async (rows: Row[], again = false) => {
    setRowErrors({});
    for (const [i, r] of rows.entries()) {
      setBusy(`Sending ${i + 1} of ${rows.length}…`);
      try {
        await request(URL, 'POST', { designerId: r.id, slackUserId: r.slackUserId, again });
      } catch (e) {
        setRowErrors(prev => ({ ...prev, [r.id]: (e as Error).message }));
      }
    }
    await load();
    setBusy(null);
  };

  const sendAgain = (r: Row) => {
    const why = r.send?.status === 'sent' ? `${r.name} was already sent this week’s score.` : `We don’t know if ${r.name}’s message arrived, so they could get it twice.`;
    if (confirm(`${why} Send it again to ${r.slackName}?`)) send([r], true);
  };

  const toSend = state?.designers.filter(ready) ?? [];
  const small = 'rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50';
  return (
    <dialog
      ref={ref}
      onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={onClose}
      aria-labelledby="send-title"
      className="m-auto w-[calc(100%-2rem)] max-w-2xl rounded-xl bg-white shadow-xl backdrop:bg-slate-900/40"
    >
      <div className="border-b border-slate-100 px-5 py-4">
        <h3 id="send-title" className="text-base font-semibold text-slate-900">Send to designers</h3>
        <p className="mt-0.5 text-sm text-slate-500">
          {weekLabel}. Each person gets a private Slack message with their score and the notes on every frame.
          {state?.onlyLocation && ` You can send to ${state.onlyLocation} designers.`}
        </p>
      </div>

      <div className="max-h-[60vh] overflow-y-auto px-5">
        {error && (
          <p className="my-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error} <button type="button" onClick={load} className="font-medium underline">Try again</button>
          </p>
        )}
        {!state && !error && <p className="py-10 text-center text-sm text-slate-500">Loading…</p>}
        {state && !state.connected && (
          <p className="py-10 text-center text-sm text-slate-600">
            Slack isn&apos;t connected to the dashboard yet. An admin needs to add the Slack app&apos;s token first.
          </p>
        )}
        {state?.connected && !state.designers.length && <p className="py-10 text-center text-sm text-slate-500">{state.onlyLocation ? `No ${state.onlyLocation} designers this week.` : 'No designers this week.'}</p>}
        {state?.connected && (
          <ul className="divide-y divide-slate-100">
            {state.designers.map(r => (
              <li key={r.id} className="py-3">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900">{r.name}</div>
                    <Status row={r} />
                  </div>
                  {r.slackUserId ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>Slack: {r.slackName}</span>
                      {r.send && r.send.status !== 'sending' && complete(r) && (
                        <button type="button" disabled={!!busy} onClick={() => sendAgain(r)} className={small}>Send again</button>
                      )}
                      <button type="button" disabled={!!busy} onClick={() => match(r, null)} className={small}>Change</button>
                    </div>
                  ) : (
                    <AccountPicker key={r.suggestedUserId} row={r} users={state.users} disabled={!!busy} onPick={id => match(r, id)} buttonClass={small} />
                  )}
                </div>
                {rowErrors[r.id] && <p className="mt-1 text-xs text-rose-700">{rowErrors[r.id]}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-slate-100 px-5 py-4">
        {busy && <span className="mr-auto text-sm text-slate-500" role="status">{busy}</span>}
        <button type="button" disabled={!!busy} onClick={() => ref.current?.close()} className="rounded-md px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Close</button>
        {state?.connected && (
          <button
            type="button"
            disabled={!!busy || !toSend.length}
            onClick={() => send(toSend)}
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
          >{toSend.length ? `Send to ${toSend.length} designer${toSend.length === 1 ? '' : 's'}` : 'No one ready to send'}</button>
        )}
      </div>
    </dialog>
  );
}

function Status({ row: r }: { row: Row }) {
  const at = r.send && new Date(r.send.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const [text, tone] =
    r.send?.status === 'sending' ? ['Sending…', 'text-slate-500']
    : r.send?.status === 'unknown' ? ['Slack didn’t confirm it was sent. Check with them first.', 'text-amber-700']
    : r.send?.changed ? [`Sent ${at}, but grading changed since`, 'text-amber-700']
    : r.send ? [`Sent ${at}${r.send.by ? ` by ${r.send.by}` : ''}`, 'text-emerald-700']
    : !r.total ? ['No frames picked', 'text-slate-500']
    : !complete(r) ? [`${r.graded} of ${r.total} frames graded`, 'text-slate-500']
    : !r.slackUserId ? ['Graded. Choose their Slack account.', 'text-amber-700']
    : ['Ready to send', 'text-indigo-700'];
  return <div className={`text-xs ${tone}`}>{text}</div>;
}

function AccountPicker({ row, users, disabled, onPick, buttonClass }: {
  row: Row; users: State['users']; disabled: boolean; onPick: (id: string) => void; buttonClass: string;
}) {
  const [id, setId] = useState(row.suggestedUserId ?? '');
  return (
    <div className="flex items-center gap-2">
      <select aria-label={`Slack account for ${row.name}`} value={id} disabled={disabled} onChange={e => setId(e.target.value)}
        className="w-48 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700">
        <option value="">Choose Slack account…</option>
        {users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
      <button type="button" disabled={disabled || !id} onClick={() => onPick(id)} className={buttonClass}>Confirm</button>
    </div>
  );
}
