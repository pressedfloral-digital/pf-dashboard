// Path-level changes for schedule_settings values.
//
// Saving a whole roster or hours map meant the last save replaced everything,
// including other people's edits and anything a stale tab didn't know about.
// Instead the dashboard sends only what it changed — a list of ops — and the
// database applies them to the current value under a row lock
// (apply_schedule_settings_patch in
// supabase/migrations/20261130120000_schedule_settings_patch_and_history.sql).
// applyOps() below must behave the same as that function.
//
// Plain objects are diffed key by key, all the way down; arrays and scalars
// are replaced whole at their path. So two people editing different people,
// fields or days both land, and the same cell is last-save-wins.

export type SettingsOp =
  | { op: 'set'; path: string[]; value: unknown }
  | { op: 'delete'; path: string[] };

type Obj = Record<string, unknown>;

export function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ak = Object.keys(a).filter(k => a[k] !== undefined);
    const bk = Object.keys(b).filter(k => b[k] !== undefined);
    if (ak.length !== bk.length) return false;
    return ak.every(k => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/** The ops that turn `from` into `to`. Empty when they're equal. */
export function diffOps(from: unknown, to: unknown, path: string[] = []): SettingsOp[] {
  if (deepEqual(from, to)) return [];
  if (!isPlainObject(from) || !isPlainObject(to)) {
    return to === undefined ? [{ op: 'delete', path }] : [{ op: 'set', path, value: to }];
  }
  const ops: SettingsOp[] = [];
  for (const k of Object.keys(to)) {
    if (to[k] === undefined) continue;
    ops.push(...diffOps(from[k], to[k], [...path, k]));
  }
  for (const k of Object.keys(from)) {
    if (from[k] !== undefined && to[k] === undefined) ops.push({ op: 'delete', path: [...path, k] });
  }
  return ops;
}

function isContainer(v: unknown): v is Obj | unknown[] {
  return typeof v === 'object' && v !== null;
}

function copy(c: Obj | unknown[]): Obj | unknown[] {
  return Array.isArray(c) ? [...c] : { ...c };
}

function setIn(c: Obj | unknown[], k: string, v: unknown) {
  if (Array.isArray(c)) {
    const i = Number(k);
    if (Number.isInteger(i) && i >= 0 && i < c.length) c[i] = v; else c.push(v);
  } else c[k] = v;
}

function getIn(c: Obj | unknown[], k: string): unknown {
  return Array.isArray(c) ? c[Number(k)] : c[k];
}

function deleteIn(c: Obj | unknown[], k: string) {
  if (Array.isArray(c)) {
    const i = Number(k);
    if (Number.isInteger(i) && i >= 0 && i < c.length) c.splice(i, 1);
  } else delete c[k];
}

/** Apply ops to a value without mutating it — same rules as the SQL function. */
export function applyOps(value: unknown, ops: SettingsOp[]): unknown {
  let root: unknown = value;
  for (const op of ops) {
    const { path } = op;
    if (path.length === 0) {
      root = op.op === 'delete' ? null : op.value;
      continue;
    }
    if (op.op === 'delete') {
      if (!isContainer(root)) continue;
      // Walk down copying; stop quietly if the path doesn't exist.
      const top = copy(root);
      let cur: Obj | unknown[] = top;
      let ok = true;
      for (let i = 0; i < path.length - 1; i++) {
        const next = getIn(cur, path[i]);
        if (!isContainer(next)) { ok = false; break; }
        const c = copy(next);
        setIn(cur, path[i], c);
        cur = c;
      }
      if (ok) { deleteIn(cur, path[path.length - 1]); root = top; }
      continue;
    }
    const top = isContainer(root) ? copy(root) : {};
    let cur: Obj | unknown[] = top;
    for (let i = 0; i < path.length - 1; i++) {
      const next = getIn(cur, path[i]);
      const c = isContainer(next) ? copy(next) : {};
      setIn(cur, path[i], c);
      cur = c;
    }
    setIn(cur, path[path.length - 1], op.value === undefined ? null : op.value);
    root = top;
  }
  return root;
}
