import { useSyncExternalStore } from 'react';
import { ApiError, client } from '../../shared/api.ts';
import { replay } from '../../shared/logbook.ts';
import type { Ev, MapInfo, Note, Place, Shift, Status, Transport, Vehicle } from '../../shared/types.ts';
import { batch, getKv, openDb, setKv, sql } from './db.ts';
import type { Statement } from './db.worker.ts';
import { downloadMap, removeOtherMaps, storedMap } from './maps.ts';

export const api = client('ridic');

export interface Snapshot {
  me: { id: string; name: string };
  shifts: Shift[];
  vehicles: (Vehicle & { odometer: number | null; place: string | null })[];
  places: Place[];
  transports: (Transport & { mine: boolean })[];
  notifications: Note[];
  map: MapInfo | null;
  push_key: string;
}
interface LocalEvent { id: string; body: string; state: 0 | 1 | 2; error: string | null }
export interface Position { shift_id: string; at: string; lat: number; lon: number; speed: number | null; accuracy: number }

export interface State {
  phase: 'loading' | 'blocked' | 'broken' | 'ready';
  error: string;
  data: Snapshot | null;
  local: (Ev & { state: 0 | 1 | 2; error: string | null })[];
  online: boolean;
  /** Přihlášení vypršelo. Záznamy zůstávají v zařízení a odešlou se po novém přihlášení. */
  loginNeeded: boolean;
  /** Odhlásil ho dispečink, ne řidič. */
  revoked: boolean;
  position: Position | null;
  gps: 'waiting' | 'ok' | 'coarse' | 'denied';
  map: { version: string; source: string } | null;
  mapProgress: number | null;
  mapError: string;
}

let state: State = {
  phase: 'loading', error: '', data: null, local: [], online: false, loginNeeded: false, revoked: false,
  position: null, gps: 'waiting', map: null, mapProgress: null, mapError: '',
};
const listeners = new Set<() => void>();
export const set = (change: Partial<State>) => {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
};
export const useStore = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => state);

// ---------- Pohled na data: snímek ze serveru + co ještě čeká v zařízení ----------

const STEP: Partial<Record<Ev['kind'], Status>> = { enroute: 'enroute', at_pickup: 'at_pickup', depart: 'onboard', arrive: 'done', failed: 'failed' };

export function view(s: State) {
  const data = s.data!;
  const local = s.local.filter((e) => e.state !== 2);
  const shifts: Shift[] = data.shifts.map((x) => ({ ...x, events: [...x.events, ...local.filter((e) => e.shift_id === x.id && !x.events.some((y) => y.id === e.id))] }));
  for (const e of local) {
    if (e.kind === 'shift_start' && !shifts.some((x) => x.id === e.shift_id)) {
      shifts.push({
        id: e.shift_id, driver_id: data.me.id, driver_name: data.me.name, vehicle_id: e.vehicle_id!,
        plate: data.vehicles.find((v) => v.id === e.vehicle_id)?.plate ?? '', started_at: e.at, ended_at: null,
        events: local.filter((x) => x.shift_id === e.shift_id),
      });
    }
  }
  const current = shifts.findLast((x) => !x.ended_at && !x.events.some((e) => e.kind === 'shift_end')) ?? null;

  const events = shifts.flatMap((x) => x.events);
  const undone = new Set(events.filter((e) => e.kind === 'undo').map((e) => e.ref_id));
  /** Co s převozem udělal tento řidič naposledy. */
  const step = (t: Transport) =>
    STEP[
      events
        .filter((e) => e.transport_id === t.id && !e.undone && !undone.has(e.id))
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
        .at(-1)?.kind as Ev['kind']
    ];
  const resolve = (t: Transport & { mine: boolean }) => {
    const own = step(t);
    // Kdo pacienta naložil, ten převoz dokončí, i když ho dispečink mezitím zrušil nebo přeřadil.
    if (own === 'onboard' || own === 'done') return { ...t, mine: true, status: own, actionable: own === 'onboard' };
    const assigned = t.driver_id === data.me.id;
    const touched = events.some((e) => e.transport_id === t.id);
    const takenByOther = !touched && (t.status === 'onboard' || t.status === 'done');
    if (!assigned || takenByOther) return { ...t, mine: assigned, status: t.status, actionable: false };
    const status: Status = t.cancelled_at ? 'cancelled' : touched ? (own ?? 'planned') : t.status;
    return { ...t, mine: true, status, actionable: status !== 'cancelled' && status !== 'failed' };
  };
  return {
    me: data.me,
    shifts,
    current,
    book: current && replay(current.events),
    transports: data.transports.map(resolve),
    unsent: s.local.filter((e) => e.state === 0).length,
    rejected: s.local.filter((e) => e.state === 2),
  };
}
export type View = ReturnType<typeof view>;
export type MyTransport = View['transports'][number];

// ---------- Zápis ----------

const loadLocal = async () => {
  const rows = await sql<LocalEvent>('select * from events order by rowid');
  set({ local: rows.map((r) => ({ ...JSON.parse(r.body), state: r.state, error: r.error })) });
};

/** Nejdřív do SQLite, teprve potom na server. Bez signálu záznam počká. */
/** Víc událostí najednou = jeden krok společné cesty, zapíše se celý, nebo vůbec. */
export async function record(...events: Omit<Ev, 'id'>[]) {
  await batch(events.map((event) => {
    const e = { id: crypto.randomUUID(), ...event };
    return ['insert into events (id, body) values (?, ?)', [e.id, JSON.stringify(e)]] as Statement;
  }));
  await loadLocal();
  void sync();
}

export const discardRejected = async (id: string) => {
  await sql('delete from events where state = 2 and id = ?', id);
  await loadLocal();
};

export async function addPosition(p: Position) {
  await sql('insert or ignore into positions (shift_id, at, lat, lon, speed, accuracy) values (?, ?, ?, ?, ?, ?)', p.shift_id, p.at, p.lat, p.lon, p.speed, p.accuracy);
  set({ position: p, gps: 'ok' });
}

// ---------- Synchronizace ----------

let running: Promise<void> | null = null;
let again = false;

/** Odešle frontu a stáhne aktuální snímek. Souběžná volání se sloučí. */
export function sync(pull = true): Promise<void> {
  if (running) {
    again ||= pull;
    return running;
  }
  running = run(pull).finally(() => {
    running = null;
    if (again) {
      again = false;
      void sync();
    }
  });
  return running;
}

async function run(pull: boolean) {
  try {
    for (;;) {
      const events = await sql<LocalEvent>('select * from events where state = 0 order by rowid limit 200');
      const positions = await sql<Position>('select shift_id, at, lat, lon, speed, accuracy from positions where sent = 0 order by at limit 1000');
      if (events.length + positions.length === 0) break;
      const { rejected } = await api<{ rejected: { id: string; reason: string }[] }>('sync', { events: events.map((e) => JSON.parse(e.body)), positions });
      await batch([
        ...events.map(({ id }): Statement => {
          const reason = rejected.find((r) => r.id === id)?.reason ?? null;
          return ['update events set state = ?, error = ? where id = ?', [reason ? 2 : 1, reason, id]];
        }),
        ...positions.map((p): Statement => ['update positions set sent = 1 where shift_id = ? and at = ?', [p.shift_id, p.at]]),
      ]);
      pull ||= events.length > 0;
    }
    if (pull) {
      const data = await api<Snapshot>('snapshot');
      const open = data.shifts.filter((s) => !s.ended_at).map((s) => s.id);
      // Odeslané události už jsou ve snímku. Polohy běžící směny necháme kvůli výpočtu km z GPS.
      await batch([
        setKv('snapshot', data),
        ['delete from events where state = 1'],
        ['delete from positions where sent = 1 and shift_id not in (select value from json_each(?))', [JSON.stringify(open)]],
      ]);
      set({ data });
      await loadLocal();
    }
    set({ online: true, loginNeeded: false });
    listen();
  } catch (e) {
    if (e instanceof ApiError && e.revoked) await revoked();
    else if (e instanceof ApiError && e.status === 401) set({ online: true, loginNeeded: true });
    else {
      set({ online: false });
      if (!(e instanceof TypeError || e instanceof DOMException)) console.error(e);
    }
    await loadLocal();
  }
}

let stream: EventSource | null = null;
/** Server jen oznámí, že se něco změnilo. */
function listen() {
  if (stream && stream.readyState !== EventSource.CLOSED) return;
  stream = new EventSource('/api/ridic/stream');
  stream.onmessage = () => void sync();
  stream.onerror = () => {
    if (stream?.readyState === EventSource.CLOSED) stream = null;
    set({ online: false });
  };
}

// ---------- Přihlášení ----------

type Me = Snapshot['me'];

/** Volá se po úplném přihlášení. */
export async function signedIn(me: Me) {
  const previous = state.data?.me ?? (await getKv<Me>('owner'));
  if (previous && previous.id !== me.id) {
    const [{ n }] = await sql<{ n: number }>('select count(*) n from events where state = 0');
    if (n > 0) {
      await api('logout', {});
      throw new ApiError(409, `V zařízení jsou neodeslané záznamy, které pořídil(a) ${previous.name}. Nejdřív se musí přihlásit a odeslat je.`);
    }
    await wipe();
  }
  set({ revoked: false });
  await sync();
}

/** Odhlášení na dálku: údaje o pacientech pryč, neodeslané záznamy jízd počkají na téhož řidiče. */
async function revoked() {
  if (!state.data) return;
  closeStream();
  await batch([setKv('owner', state.data.me), ["delete from kv where key = 'snapshot'"], ['delete from positions'], ['delete from events where state <> 0']]);
  set({ data: null, loginNeeded: false, revoked: true, position: null });
}

const closeStream = () => {
  stream?.close();
  stream = null;
};

/** Odhlášení smaže ze zařízení údaje o pacientech. Mapa zůstává. */
export async function logout() {
  await api('logout', {});
  closeStream();
  const subscription = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
  await subscription?.unsubscribe();
  await wipe();
}

const wipe = async () => {
  await batch([['delete from events'], ['delete from positions'], ["delete from kv where key in ('snapshot', 'owner')"]]);
  set({ data: null, local: [], loginNeeded: false, position: null });
};

// ---------- Mapa ----------

export async function updateMap() {
  const info = state.data?.map;
  if (!info || state.mapProgress != null) return;
  set({ mapProgress: 0, mapError: '' });
  try {
    const map = await downloadMap(info, (mapProgress) => set({ mapProgress }));
    set({ map });
    await removeOtherMaps(map.version);
  } catch (e) {
    set({ mapError: (e as Error).message });
  } finally {
    set({ mapProgress: null });
  }
}

// ---------- Start ----------

export async function start() {
  try {
    await openDb(() => set({ phase: 'blocked' }));
    set({ data: await getKv<Snapshot>('snapshot') });
    await loadLocal();
    set({ phase: 'ready', map: await storedMap() });
    void navigator.storage.persist?.(); // aby prohlížeč data nesmazal při nedostatku místa
    await sync();
    setInterval(async () => {
      const [{ n }] = await sql<{ n: number }>('select count(*) n from events where state = 0');
      void sync(n > 0 || !state.online);
    }, 10_000);
    addEventListener('online', () => void sync());
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void sync());
  } catch (e) {
    set({ phase: 'broken', error: (e as Error).message });
  }
}
