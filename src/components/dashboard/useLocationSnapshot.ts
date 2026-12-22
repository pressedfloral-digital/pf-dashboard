import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { UnsortedOrder, UuidOrderEntry } from '@/app/api/location-counts/route';

export type { UnsortedOrder, UuidOrderEntry };

export interface LocationSnapshot {
  Utah: Record<string, number>;
  Georgia: Record<string, number>;
  UtahOrders: Record<string, UuidOrderEntry[]>;
  GeorgiaOrders: Record<string, UuidOrderEntry[]>;
  unsortedOrders: UnsortedOrder[];
  totalUnsorted: number;
  genuinelyUnsorted: number;
  assumedCancelledCount: number;
  pfTotal: number;
  lastSynced: string;
}

const statuses = [
  'bouquetReceived', 'checkedOn', 'progress', 'almostReadyToFrame',
  'readyToFrame', 'frameCompleted', 'disapproved', 'approved', 'noResponse',
  'readyToSeal', 'glued', 'readyToPackage', 'readyToFulfill', 'preparingToBeShipped',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isStatusMap(value: unknown, isEntry: (entry: unknown) => boolean): boolean {
  return isRecord(value) && statuses.every(status => Object.hasOwn(value, status))
    && Object.values(value).every(isEntry);
}

function isNullableString(value: unknown): boolean {
  return value === null || typeof value === 'string';
}

function isOrderList(orders: unknown): boolean {
  return Array.isArray(orders)
    && orders.every(order => isRecord(order)
      && typeof order.uuid === 'string' && typeof order.orderNum === 'string' && typeof order.status === 'string'
      && isNullableString(order.location) && isNullableString(order.staffName) && isNullableString(order.orderDate));
}

function isLocationSnapshot(value: unknown): value is LocationSnapshot {
  return isRecord(value) && isStatusMap(value.Utah, isCount) && isStatusMap(value.Georgia, isCount)
    && isStatusMap(value.UtahOrders, isOrderList) && isStatusMap(value.GeorgiaOrders, isOrderList)
    && Array.isArray(value.unsortedOrders) && value.unsortedOrders.every(order => isRecord(order)
      && typeof order.orderNum === 'string' && typeof order.assumedCancelled === 'boolean'
      && Array.isArray(order.statuses) && order.statuses.every(status => typeof status === 'string'))
    && isCount(value.totalUnsorted) && isCount(value.genuinelyUnsorted)
    && isCount(value.assumedCancelledCount) && isCount(value.pfTotal) && typeof value.lastSynced === 'string';
}

async function fetchLocationSnapshot(signal: AbortSignal): Promise<LocationSnapshot> {
  const response = await fetch('/api/location-counts', { signal, cache: 'no-store' });
  const payload: unknown = await response.json().catch(() => null);
  if (isRecord(payload) && 'error' in payload) {
    throw new Error(typeof payload.error === 'string' && payload.error ? payload.error : 'Unable to load location data.');
  }
  if (!response.ok) throw new Error(`Unable to load location data (HTTP ${response.status}).`);
  if (!isLocationSnapshot(payload)) throw new Error('Invalid location data received.');
  return payload;
}

export function getLocationQueues(counts: Record<string, number>) {
  return {
    designable: counts.readyToFrame + counts.almostReadyToFrame,
    preservation: counts.bouquetReceived + counts.checkedOn + counts.progress,
    fulfillment: counts.approved + counts.glued,
  };
}

export function useLocationSnapshot() {
  const [snapshot, setSnapshot] = useState<{ data: LocationSnapshot | null; loading: boolean; error: string }>({
    data: null, loading: true, error: '',
  });
  const owner = useRef<{ request: AbortController | null } | null>(null);

  const load = useCallback(async ({ reusePending = false } = {}) => {
    const current = owner.current;
    if (!current || (reusePending && current.request)) return;

    current.request?.abort();
    const request = new AbortController();
    current.request = request;
    setSnapshot(previous => ({ ...previous, loading: true, error: '' }));
    try {
      const data = await fetchLocationSnapshot(request.signal);
      if (!request.signal.aborted) setSnapshot({ data, loading: false, error: '' });
    } catch (error) {
      if (!request.signal.aborted) setSnapshot(previous => ({
        ...previous, loading: false, error: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      if (current.request === request) current.request = null;
    }
  }, []);

  useLayoutEffect(() => {
    const current: NonNullable<typeof owner.current> = { request: null };
    owner.current = current;
    // Let React finish replaying setup/cleanup before issuing the initial read.
    queueMicrotask(() => {
      if (owner.current === current) void load({ reusePending: true });
    });
    return () => {
      owner.current = null;
      current.request?.abort();
    };
  }, [load]);

  return { ...snapshot, load };
}
