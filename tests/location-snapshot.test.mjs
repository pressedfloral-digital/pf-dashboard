import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test, beforeEach } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import ts from 'typescript';
import { derivePermissions } from '../src/lib/permissions.ts';

// Shallow-render the real dashboard and sorted section with unrelated tabs stubbed.
const dashboardDir = new URL('../src/components/dashboard/', import.meta.url);
const realModules = new Map(['DashboardClient.tsx', 'SortedLocationSection.tsx', 'useLocationSnapshot.ts']
  .map(file => [file.split('.')[0], new URL(file, dashboardDir).href]));
const stub = source => ({ url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true });
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL?.startsWith(dashboardDir.href)) return nextResolve(specifier, context);
    if (specifier === 'react') return stub('export const { useState, useMemo, useRef, useCallback, useEffect, useLayoutEffect } = globalThis.locationTestHooks;');
    if (specifier === '@/hooks/useCurrentUser') return stub('export const useCurrentUser = () => globalThis.locationTestProfile;');
    if (specifier === '@/components/ui/card') return stub('export const Card = "card", CardContent = "card-content", CardHeader = "card-header", CardTitle = "card-title";');
    if (specifier === './dashboardHelp') return stub('export const statusHelpKey = () => null;');
    if (specifier === './HelpTip') return stub('export const HelpTip = "help-tip", HelpTipProvider = "help-provider", HelpToggle = "help-toggle";');
    if (specifier.startsWith('./')) {
      const name = specifier.slice(2);
      if (realModules.has(name)) return { url: realModules.get(name), shortCircuit: true };
      return stub(`export const ${name} = "${name}"; export default ${name};`);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.startsWith(dashboardDir.href) || !url.endsWith('.tsx')) return nextLoad(url, context);
    const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext },
    }).outputText;
    return { format: 'module', source, shortCircuit: true };
  },
});

let frame;
function state(initial) {
  const index = frame.index++;
  if (!(index in frame.slots)) {
    const slot = { value: typeof initial === 'function' ? initial() : initial };
    slot.set = next => { slot.value = typeof next === 'function' ? next(slot.value) : next; };
    frame.slots[index] = slot;
  }
  const slot = frame.slots[index];
  return [slot.value, slot.set];
}
function memo(compute, deps) {
  const index = frame.index++;
  const previous = frame.slots[index];
  if (previous && deps.every((dep, index) => Object.is(dep, previous.deps[index]))) return previous.value;
  const value = compute();
  frame.slots[index] = { value, deps };
  return value;
}
function effect(setup, deps) {
  memo(() => frame.effects.push(setup), deps);
}
globalThis.locationTestHooks = {
  useState: state, useMemo: memo, useEffect: effect, useLayoutEffect: effect,
  useRef: initial => state(() => ({ current: initial }))[0],
  useCallback: (callback, deps) => memo(() => callback, deps),
};

const { DashboardClient } = await import('../src/components/dashboard/DashboardClient.tsx');
const { SortedLocationSection } = await import('../src/components/dashboard/SortedLocationSection.tsx');

function mount() {
  const cleanups = [];
  const component = { slots: [], effects: [] };
  return {
    render(element, replay = false) {
      component.index = 0;
      frame = component;
      const tree = element.type(element.props);
      frame = null;
      for (const setup of component.effects.splice(0)) {
        if (replay) setup()?.();
        cleanups.push(setup());
      }
      return tree;
    },
    unmount() {
      for (const cleanup of cleanups.splice(0)) cleanup?.();
    },
  };
}

function find(tree, match) {
  if (Array.isArray(tree)) {
    for (const child of tree) {
      const found = find(child, match);
      if (found) return found;
    }
  } else if (tree?.props) {
    return match(tree) ? tree : find(tree.props.children, match);
  }
}

const pipeline = [{ status: 'readyToFrame', location: 'Utah', count: 999 }];
let requests, department, section, departmentKey;
function screen({ replay = false } = {}) {
  const root = DashboardClient({ pipeline });
  if (departmentKey !== root.key) {
    section?.unmount();
    department?.unmount();
    section = department = undefined;
    departmentKey = root.key;
  }
  if (root.key === null) return { root };
  department ??= mount();
  const tree = department.render(root, replay);
  const sorted = find(tree, node => node.type === SortedLocationSection);
  const schedule = find(tree, node => node.type === 'SchedulePage')?.props;
  if (sorted) section ??= mount();
  else {
    section?.unmount();
    section = undefined;
  }
  return { tree, sorted: sorted?.props, sortedTree: sorted && section.render(sorted), schedule };
}

function button(tree, id) {
  return find(tree, node => node.type === 'button' && node.props.children?.props?.id === id);
}
function tab(name) {
  button(screen().tree, `tab.${name}`).props.onClick();
  return screen();
}
function action(name) {
  button(screen().sortedTree, `sorted.${name}`).props.onClick();
}

function user(role, id = role) {
  const profile = { role, location: 'Utah', department: 'Design', clerk_user_id: id };
  return { profile, permissions: derivePermissions(profile) };
}
function profile(user, overrides = {}) {
  globalThis.locationTestProfile = { user, realUser: user, loading: false, error: null, ...overrides };
}

const statuses = [
  'bouquetReceived', 'checkedOn', 'progress', 'almostReadyToFrame', 'readyToFrame',
  'frameCompleted', 'disapproved', 'approved', 'noResponse', 'readyToSeal',
  'glued', 'readyToPackage', 'readyToFulfill', 'preparingToBeShipped',
];
function snapshot(scale = 1) {
  const counts = location => Object.fromEntries(statuses.map((status, index) => [status, (index + 1) * location * scale]));
  const orders = location => Object.fromEntries(statuses.map(status => [status, status === 'readyToFrame' ? [{
    uuid: `fixture-${location}-${scale}`, orderNum: '24001', status, location, staffName: null, orderDate: '2026-12-01',
  }] : []]));
  return {
    Utah: counts(1), Georgia: counts(2), UtahOrders: orders('Utah'), GeorgiaOrders: orders('Georgia'),
    unsortedOrders: [{ orderNum: '24002', statuses: ['progress'], assumedCancelled: false }],
    totalUnsorted: 1, genuinelyUnsorted: 1, assumedCancelledCount: 0, pfTotal: 315 * scale + 1,
    lastSynced: 'cache populated',
  };
}
function assertQueues(props, scale) {
  assert.ok(props);
  assert.equal(props.countsLoading, scale === undefined);
  for (const [name, value] of Object.entries({
    utahDesignable: 9, georgiaDesignable: 18, utahPreservation: 6, georgiaPreservation: 12,
    utahFulfillment: 19, georgiaFulfillment: 38,
  })) assert.equal(props[name], scale === undefined ? undefined : value * scale, name);
}

const reads = () => requests.filter(request => request.path === '/api/location-counts');
async function reply(request, payload, status = 200) {
  request.resolve(Response.json(payload, { status }));
  await setImmediate();
}

beforeEach(context => {
  requests = [];
  profile(user('manager'));
  context.mock.method(globalThis, 'fetch', (path, options) => new Promise((resolve, reject) => {
    requests.push({ path, options, resolve, reject });
  }));
  context.after(() => {
    department?.unmount();
    section?.unmount();
    department = section = departmentKey = undefined;
  });
});

test('waits for dashboard access and keeps existing roles and pipeline data', async () => {
  profile(user('manager'), { loading: true });
  screen();
  profile(user('manager'), { error: 'Profile unavailable' });
  screen();
  profile(null);
  screen();
  profile(user('user'));
  assert.equal(screen().root.type, 'MyDashboardClient');
  await setImmediate();
  assert.equal(requests.length, 0);

  profile(user('manager'));
  const { tree } = screen({ replay: true });
  const pipelineProps = find(tree, node => node.type === 'PipelineSection').props;
  assert.equal(pipelineProps.pipeline, pipeline);
  assert.equal(pipelineProps.departmentFilter, 'Design');
  await setImmediate();
  assert.equal(reads().length, 1);
  assert.equal(tab('scheduling').schedule.canEditUtah, true);
  assert.equal(screen().schedule.canEditGeorgia, false);

  profile(user('viewer'));
  assert.ok(button(screen().tree, 'tab.scheduling'));
  assert.equal(button(screen().tree, 'tab.team'), undefined);
  assert.equal(tab('scheduling').schedule.canEditUtah, false);
  await setImmediate();
  assert.equal(reads().length, 2);
});

test('shares one pending read across tab changes and refreshes on a settled return', async () => {
  screen();
  await setImmediate();
  assert.equal(reads().length, 1);
  assertQueues(tab('scheduling').schedule);
  tab('dashboard');
  assertQueues(tab('scheduling').schedule);
  await setImmediate();
  assert.equal(reads().length, 1);
  assert.equal(reads()[0].options.signal.aborted, false);

  await reply(reads()[0], snapshot());
  assertQueues(screen().schedule, 1);
  const returned = tab('dashboard');
  assert.deepEqual(returned.sorted.data, snapshot());
  assert.deepEqual(find(returned.sortedTree, node => node.props.name === 'Utah').props.orders, snapshot().UtahOrders);
  assert.equal(reads().length, 2);
  tab('dashboard');
  assert.equal(reads().length, 2);
  tab('scheduling');
  await reply(reads()[1], snapshot(2));
  assertQueues(screen().schedule, 2);
});

test('manual refresh and each successful action load exactly one fresh snapshot', async () => {
  screen();
  await setImmediate();
  await reply(reads()[0], snapshot());

  const actions = [
    ['refresh'],
    ['sync', '/api/cron/uuid-location-sync', 'GET', { synced: 1 }],
    ['resolve', '/api/admin/resolve-unassigned', 'POST', { resolved: 1 }],
  ];
  for (const [index, [name, path, method, success]] of actions.entries()) {
    const before = reads().length;
    action(name);
    if (path) {
      assert.equal(requests.at(-1).path, path);
      assert.equal(requests.at(-1).options.method, method);
      assert.equal(reads().length, before);
      await reply(requests.at(-1), success);
    }
    assert.equal(reads().length, before + 1);
    assert.equal(reads().at(-1).options.cache, 'no-store');
    const next = snapshot(index + 2);
    await reply(reads().at(-1), next);
    assert.deepEqual(screen().sorted.data, next);
    assertQueues(tab('scheduling').schedule, index + 2);
    tab('dashboard');
    assert.equal(reads().length, before + 2);
    await reply(reads().at(-1), next);
  }

  action('sync');
  await reply(requests.at(-1), { synced: 1 }, 503);
  action('resolve');
  await reply(requests.at(-1), { error: 'Forbidden' });
  assert.equal(reads().length, 7);
});

test('errors preserve good data, never publish zero on failure, and allow recovery', async () => {
  screen();
  await setImmediate();
  reads()[0].reject(new Error('Network unavailable'));
  await setImmediate();
  assert.match(screen().sorted.error, /Network unavailable/);
  assertQueues(tab('scheduling').schedule);

  tab('dashboard');
  await reply(reads().at(-1), snapshot(), 503);
  assert.match(screen().sorted.error, /503/);
  assert.equal(screen().sorted.data, null);

  action('refresh');
  await reply(reads().at(-1), { ...snapshot(), error: 'API busy' });
  assert.match(screen().sorted.error, /API busy/);
  assert.equal(screen().sorted.data, null);

  action('refresh');
  await reply(reads().at(-1), { ...snapshot(), Georgia: {} });
  assert.match(screen().sorted.error, /Invalid location data/);
  assert.equal(screen().sorted.data, null);

  action('refresh');
  await reply(reads().at(-1), snapshot(2));
  assert.equal(screen().sorted.error, '');
  action('refresh');
  const malformed = snapshot(3);
  malformed.UtahOrders.readyToFrame = [null];
  await reply(reads().at(-1), malformed);
  assert.match(screen().sorted.error, /Invalid location data/);
  assert.deepEqual(screen().sorted.data, snapshot(2));
  assertQueues(tab('scheduling').schedule, 2);

  tab('dashboard');
  await reply(reads().at(-1), snapshot(0));
  assertQueues(tab('scheduling').schedule, 0);
});

test('a successful sync during a tab switch supersedes an older in-flight read', async () => {
  screen();
  await setImmediate();
  action('sync');
  tab('scheduling');
  await reply(requests.at(-1), { synced: 1 });
  assert.equal(reads().length, 2);
  assert.equal(reads()[0].options.signal.aborted, true);
  await reply(reads()[1], snapshot(2));
  await reply(reads()[0], snapshot());
  assertQueues(screen().schedule, 2);
});

test('changing identity discards the old request and ignores a late mutation callback', async () => {
  screen();
  await setImmediate();
  action('resolve');
  const oldMutation = requests.at(-1);
  profile(user('manager', 'different-effective-user'), { realUser: user('manager') });
  assert.equal(screen().sorted.data, null);
  await setImmediate();
  assert.equal(reads().length, 2);
  assert.equal(reads()[0].options.signal.aborted, true);
  await reply(reads()[1], snapshot(2));
  await reply(reads()[0], snapshot(9));
  await reply(oldMutation, { resolved: 1 });
  assert.equal(reads().length, 2);
  assert.deepEqual(screen().sorted.data, snapshot(2));

  profile(user('manager', 'different-effective-user'), { realUser: user('admin') });
  assert.equal(screen().sorted.data, null);
  await setImmediate();
  assert.equal(reads().length, 3);
});
