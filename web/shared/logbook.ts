import type { Ev, Transport } from './types.ts';

/** Sanita ZDS uveze nejvýš 4 osoby včetně doprovodu. */
export const CAPACITY = 4;

export interface Leg {
  departAt: string;
  arriveAt: string;
  from: string;
  to: string;
  km: number;
  odometer: number;
  /** Převozy na palubě během úseku, prázdné pole = jízda bez pacienta. */
  onboard: string[];
}

/**
 * Přehraje události směny a vrátí knihu jízd i aktuální stav vozidla.
 * Km se počítají mezi stavy tachometru, ne po pacientech, takže společná jízda se nezapočte dvakrát.
 */
export function replay(events: Ev[]) {
  const undone = new Set(events.filter((e) => e.kind === 'undo').map((e) => e.ref_id));
  const valid = events
    .filter((e) => e.kind !== 'undo' && !e.undone && !undone.has(e.id))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const legs: Leg[] = [];
  const delivered: string[] = [];
  let onboard: string[] = [];
  let boarded: string[] = [];
  let place = '';
  let odometer: number | null = null;
  let departAt = '';
  let heading: { transport_id: string | null; place: string } | null = null;
  let atPickup: string | null = null;

  for (const e of valid) {
    if (e.odometer != null) {
      const to = e.place || place;
      if (odometer != null && (to !== place || e.odometer > odometer)) {
        const km = Math.max(0, e.odometer - odometer);
        legs.push({ departAt, arriveAt: e.at, from: place, to, km, odometer: e.odometer, onboard });
      }
      place = to;
      odometer = e.odometer;
    }
    const id = e.transport_id ?? null;
    switch (e.kind) {
      case 'enroute':
        heading = { transport_id: id, place: e.place ?? '' };
        break;
      case 'at_pickup':
        heading = null;
        atPickup = id;
        break;
      case 'depart':
        heading = null;
        atPickup = null;
        if (id && !onboard.includes(id)) onboard = [...onboard, id];
        if (id && !boarded.includes(id)) boarded = [...boarded, id];
        break;
      case 'arrive':
        onboard = onboard.filter((x) => x !== id);
        if (id) delivered.push(id);
        break;
      case 'failed':
        if (heading?.transport_id === id) heading = null;
        if (atPickup === id) atPickup = null;
        break;
      case 'free_arrive':
        heading = null;
        break;
    }
    // Když řidič neoznačí odjezd, začíná další úsek poslední známou událostí.
    departAt = e.at;
  }

  const sum = (full: boolean) => legs.filter((l) => l.onboard.length > 0 === full).reduce((km, l) => km + l.km, 0);
  const last = valid.at(-1);
  return {
    legs,
    place,
    odometer,
    onboard,
    boarded,
    delivered,
    heading,
    atPickup,
    fullKm: sum(true),
    emptyKm: sum(false),
    startedAt: valid.find((e) => e.kind === 'shift_start')?.at,
    endedAt: valid.findLast((e) => e.kind === 'shift_end')?.at,
    startOdometer: valid.find((e) => e.odometer != null)?.odometer ?? null,
    /** Poslední krok, který jde vrátit. Začátek ani konec směny vrátit nejde. */
    undoable: last && last.kind !== 'shift_start' && last.kind !== 'shift_end' ? last : null,
  };
}
export type Logbook = ReturnType<typeof replay>;

export const people = (ids: string[], transports: Transport[]) =>
  ids.reduce((n, id) => n + 1 + (transports.find((t) => t.id === id)?.escorts ?? 0), 0);

type Planned = Pick<Transport, 'id' | 'day' | 'pickup' | 'arrive_by' | 'escorts' | 'driver_id' | 'status'>;

/** Nejvyšší počet osob, které by měl řidič podle plánu najednou ve voze během daného převozu. */
export function peakLoad(t: Planned, all: Planned[]) {
  const end = (x: Planned) => x.arrive_by ?? '23:59';
  const together = all.filter(
    (x) =>
      x.id !== t.id && x.driver_id === t.driver_id && x.day === t.day && x.status !== 'cancelled' && x.status !== 'failed' &&
      x.pickup < end(t) && t.pickup < end(x),
  );
  const starts = [t, ...together].map((x) => x.pickup).filter((s) => s >= t.pickup);
  return Math.max(
    ...starts.map((s) => [t, ...together].filter((x) => x.pickup <= s && s < end(x)).reduce((n, x) => n + 1 + x.escorts, 0)),
    1 + t.escorts,
  );
}
