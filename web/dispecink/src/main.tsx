import { Ambulance, Archive, Bell, BookOpenText, CheckCheck, LayoutDashboard, LockKeyhole, LogOut, Map as MapIcon, Plus, Printer, Route, ScrollText, Send, Settings2, Table2, UserRoundX } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, client } from '../../shared/api.ts';
import { CAPACITY, peakLoad, people, replay } from '../../shared/logbook.ts';
import { MapView, remoteMap, type Pin } from '../../shared/map.tsx';
import '../../shared/style.css';
import { ago, czDay, hm, pragueDay } from '../../shared/time.ts';
import { details, type MapInfo, type Note, type Place, type Shift, type Transport, type Vehicle } from '../../shared/types.ts';
import { Clock, DayPicker, ErrorBox, Label, LogbookTable, Logo, Modal, StatusChip, useSubmit, Welcome } from '../../shared/ui.tsx';
import { ring, useAlarm } from '../../shared/alarm.ts';
import { LoginForm, Security } from '../../shared/security.tsx';
import { Admin } from './Admin.tsx';
import { ArchivePage } from './Archive.tsx';
import { AuditPage } from './Audit.tsx';
import { TransportForm } from './TransportForm.tsx';

export const api = client('dispecink');

export interface User { id: string; login: string; name: string; role: 'ridic' | 'dispecink'; active: boolean; totp: boolean; passkeys: number; devices: number; last_seen_at: string | null }
type Live = Shift & { pos_at: string | null; lat: number | null; lon: number | null; speed: number | null };
export interface Overview {
  me: { id: string; name: string };
  /** Prázdný kód má původní firma, její účty se přihlašují bez přípony. */
  company: { code: string; name: string };
  vehicles: Vehicle[];
  users: User[];
  places: Place[];
  live: Live[];
  notifications: Note[];
  map: MapInfo | null;
}
interface DayData { shifts: Shift[]; transports: Transport[] }

/** Drží aktuální data. Server jen oznámí změnu, stahuje se vždy celý (malý) přehled. */
function useData(day: string) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [days, setDays] = useState<Record<string, DayData>>({});
  const [login, setLogin] = useState(false);
  const [online, setOnline] = useState(true);
  const busy = useRef(false);
  const queued = useRef<'positions' | 'all' | null>(null);
  const wanted = useRef(day);
  wanted.current = day;

  const load = useCallback(async (what: 'positions' | 'all' = 'all') => {
    if (busy.current) {
      if (queued.current !== 'all') queued.current = what;
      return;
    }
    busy.current = true;
    try {
      const today = pragueDay();
      const need = what === 'all' ? [...new Set([today, wanted.current])] : [];
      const [o, ...loaded] = await Promise.all([api<Overview>('overview'), ...need.map((d) => api<DayData>(`day?day=${d}`))]);
      setOverview(o);
      if (need.length) setDays(Object.fromEntries(need.map((d, i) => [d, loaded[i]])));
      setLogin(false);
      setOnline(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setLogin(true);
      else setOnline(false);
    } finally {
      busy.current = false;
      const next = queued.current;
      queued.current = null;
      if (next) void load(next);
    }
  }, []);

  useEffect(() => void load(), [load, day]);
  const signedIn = overview !== null && !login;
  useEffect(() => {
    if (!signedIn) return;
    const stream = new EventSource('/api/dispecink/stream');
    stream.onmessage = (e) => void load(e.data === 'positions' ? 'positions' : 'all');
    stream.onerror = () => {
      setOnline(false);
      if (stream.readyState === EventSource.CLOSED) void load(); // odhlášení, nebo výpadek na proxy
    };
    const timer = setInterval(() => void load(), 60_000); // pojistka a posun „před x min“
    return () => {
      stream.close();
      clearInterval(timer);
    };
  }, [signedIn, load]);
  return { overview, days, login, online, load };
}

const PAGES = { overview: ['Přehled', LayoutDashboard], transports: ['Převozy', Route], logbook: ['Kniha jízd', BookOpenText], archive: ['Archiv', Archive], admin: ['Správa', Settings2], audit: ['Protokol', ScrollText] } as const;
type Page = keyof typeof PAGES;

function App() {
  const [page, setPage] = useState<Page>('overview');
  const [day, setDay] = useState(pragueDay());
  const { overview, days, login, online, load } = useData(day);
  const [form, setForm] = useState<Transport | 'new' | null>(null);
  const [bell, setBell] = useState(false);
  const [message, setMessage] = useState(false);
  const [security, setSecurity] = useState(false);
  useAlarm(overview?.notifications);

  if (login) {
    return (
      <Welcome claim="Každá sanita, každý převoz, na jedné mapě.">
        <LoginForm title="Přihlášení dispečinku" api={api} onDone={() => load()} />
      </Welcome>
    );
  }
  if (!overview) return <p className="p-6">{online ? 'Načítám…' : 'Server neodpovídá, zkouším to znovu.'}{!online && <button className="btn-plain ml-3" onClick={() => load()}>Zkusit teď</button>}</p>;

  const today = days[pragueDay()] ?? { shifts: [], transports: [] };
  const shown = days[day];
  const unread = overview.notifications.filter((n) => !n.read_at).length;
  return (
    <div className="flex h-full flex-col bg-ink lg:flex-row">
      <aside className="no-print flex shrink-0 items-center gap-2 overflow-x-auto p-3 text-white lg:w-60 lg:flex-col lg:items-stretch lg:p-4">
        <span className="flex items-center gap-3 px-1 text-xl font-bold tracking-tight lg:mb-6 lg:px-2"><Logo size={38} /> <span className="max-sm:sr-only">MSANITA{overview.company.code && <span className="block text-sm font-medium text-slate-300">{overview.company.name}</span>}</span></span>
        <nav className="flex gap-1 lg:flex-col" aria-label="Hlavní">
          {(Object.keys(PAGES) as Page[]).map((p) => {
            const [name, Icon] = PAGES[p];
            return (
              <button key={p} className={`btn justify-start px-4 ${page === p ? 'bg-white text-ink' : 'text-slate-200 hover:bg-ink-2'}`} aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)}><Icon size={20} /> {name}</button>
            );
          })}
        </nav>
        <div className="flex gap-1 lg:mt-auto lg:flex-col">
          <button className="btn justify-start px-4 text-slate-200 hover:bg-ink-2" onClick={() => setMessage(true)}><Send size={20} /> Zpráva řidičům</button>
          <button className="btn justify-start px-4 text-slate-200 hover:bg-ink-2" onClick={() => setSecurity(true)}><LockKeyhole size={20} /> Zabezpečení</button>
          <button className="btn justify-start px-4 text-slate-200 hover:bg-ink-2" title={overview.me.name} onClick={() => api('logout', {}).then(() => location.reload())}><LogOut size={20} /> Odhlásit</button>
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-t-3xl bg-fog lg:rounded-l-3xl lg:rounded-tr-none">
      <header className="no-print flex flex-wrap items-center gap-3 px-5 pt-4">
        <h1 className="text-3xl font-bold tracking-tight">{PAGES[page][0]}</h1>
        <span className="text-dim max-sm:hidden"><Clock /></span>
        <button className="btn-plain ml-auto" onClick={() => setBell(true)} aria-label={`Oznámení, nepřečtených ${unread}`}>
          <Bell size={20} /> {unread > 0 && <span className="rounded-full bg-brand px-2 text-sm text-white" data-testid="unread">{unread}</span>}
        </button>
        <button className="btn-brand" onClick={() => setForm('new')}><Plus size={20} /> Nový převoz</button>
      </header>
      {!online && <p role="status" className="mx-5 mt-3 rounded-2xl bg-amber-100 px-4 py-3 text-amber-950">Není spojení se serverem. Zobrazená data nemusí být aktuální.</p>}

      <main className="min-h-0 flex-1 overflow-y-auto p-5">
        {page === 'overview' && <LivePage data={overview} today={today} onReload={load} onEdit={setForm} />}
        {page === 'transports' && (
          <div className="space-y-3">
            <DayPicker day={day} onChange={setDay} />
            <TransportTable list={shown?.transports.filter((t) => t.day === day)} data={overview} onEdit={setForm} />
          </div>
        )}
        {page === 'logbook' && <LogbookPage day={day} setDay={setDay} data={shown} />}
        {page === 'archive' && <ArchivePage users={overview.users} />}
        {page === 'admin' && <Admin data={overview} onSaved={load} />}
        {page === 'audit' && <AuditPage users={overview.users} />}
      </main>
      </div>

      {form && <TransportForm transport={form === 'new' ? null : form} day={page === 'transports' ? day : pragueDay()} data={overview} transports={Object.values(days).flatMap((d) => d.transports)} onClose={() => setForm(null)} onSaved={load} />}
      {security && <Modal title={overview.me.name} onClose={() => { setSecurity(false); void load(); }}><Security api={api} /></Modal>}
      {message && <MessageForm data={overview} onClose={() => setMessage(false)} />}
      {bell && (
        <Modal title="Oznámení" onClose={() => { setBell(false); if (unread) void api('notifications/read', {}).then(() => load()); }}>
          <ul className="divide-y divide-line">
            {overview.notifications.map((n) => (
              <li key={n.id} className={`py-3 ${n.read_at ? '' : 'border-l-4 border-l-brand pl-3'}`}>
                <p className="flex justify-between gap-3"><strong>{n.title}</strong><span className="text-sm whitespace-nowrap text-dim">{ago(n.created_at)}</span></p>
                <p>{n.body}</p>
              </li>
            ))}
            {overview.notifications.length === 0 && <li>Zatím žádná oznámení.</li>}
          </ul>
          <button className="btn-plain mt-4" onClick={() => ring()}>Vyzkoušet zvuk</button>
        </Modal>
      )}
    </div>
  );
}

const STALE = 5 * 60_000;

function describe(s: Live, transports: Transport[]) {
  const book = replay(s.events);
  const name = (id: string) => transports.find((t) => t.id === id)?.patient ?? 'pacient';
  // Převoz mohl být po vyjetí zrušen nebo přeřazen.
  const still = (id: string) => transports.some((t) => t.id === id && t.driver_id === s.driver_id && !t.cancelled_at);
  const heading = book.heading && (!book.heading.transport_id || still(book.heading.transport_id)) ? book.heading : null;
  const stale = !s.pos_at || Date.now() - Date.parse(s.pos_at) > STALE;
  const [state, color] = book.onboard.length
    ? [`Veze: ${book.onboard.map(name).join(', ')}`, '#0a7a48']
    : book.atPickup && still(book.atPickup)
      ? [`U pacienta: ${name(book.atPickup)}`, '#b45309']
      : heading
        ? [heading.transport_id ? `Jede k pacientovi: ${name(heading.transport_id)}` : `Jede bez pacienta: ${heading.place}`, '#b45309']
        : [`Volný, ${book.place}`, '#0e1b2e'];
  return { book, state, stale, color: stale ? '#64748b' : color, load: people(book.onboard, transports) };
}

function LivePage({ data, today, onReload, onEdit }: { data: Overview; today: DayData; onReload: () => void; onEdit: (t: Transport) => void }) {
  const [mode, setMode] = useState<'map' | 'table'>('map');
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [closing, setClosing] = useState<Live | null>(null);
  const live = data.live.map((s) => ({ s, ...describe(s, today.transports) }));
  const pins = useMemo<Pin[]>(
    () => live.flatMap(({ s, color }) => (s.lat != null && s.lon != null ? [{ id: s.id, lat: s.lat, lon: s.lon, label: s.plate, color }] : [])),
    // eslint-disable-next-line
    [data, today],
  );
  const parked = data.vehicles.filter((v) => v.active && !data.live.some((s) => s.vehicle_id === v.id));
  const unassigned = today.transports.filter((t) => t.status === 'unassigned');
  const next = (s: Live) => today.transports.find((t) => t.driver_id === s.driver_id && t.status === 'planned');

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-stretch gap-3">
        <Tile icon={<Ambulance size={22} />} name="Vozidla ve službě" value={`${live.length} z ${live.length + parked.length}`} />
        <Tile icon={<Route size={22} />} name="Dnes převozů" value={today.transports.filter((t) => t.status !== 'cancelled').length} />
        <Tile icon={<CheckCheck size={22} />} name="Hotovo" value={today.transports.filter((t) => t.status === 'done').length} />
        <Tile icon={<UserRoundX size={22} />} name="Bez řidiče" value={unassigned.length} alert={unassigned.length > 0} />
        <div className="flex items-center gap-1 self-center rounded-2xl bg-white p-1 shadow-card" role="group" aria-label="Zobrazení">
          <button className={`btn min-h-11 rounded-xl px-4 ${mode === 'map' ? 'bg-ink text-white' : 'hover:bg-fog'}`} aria-pressed={mode === 'map'} onClick={() => setMode('map')}><MapIcon size={18} /> Mapa</button>
          <button className={`btn min-h-11 rounded-xl px-4 ${mode === 'table' ? 'bg-ink text-white' : 'hover:bg-fog'}`} aria-pressed={mode === 'table'} onClick={() => setMode('table')}><Table2 size={18} /> Tabulka</button>
        </div>
      </div>
      {mode === 'map' ? (
        <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[1fr_21rem]">
          <div className="min-h-96 overflow-hidden rounded-3xl shadow-card"><MapView source={data.map && remoteMap(data.map.url)} pins={pins} focus={focus} /></div>
          <ul className="space-y-3 overflow-y-auto pb-2">
            {live.map(({ s, state, stale, color, load }) => (
              <li key={s.id} data-testid="live">
                <button className="card block w-full text-left transition hover:-translate-y-0.5" disabled={s.lat == null} title="Ukázat na mapě" onClick={() => setFocus({ id: s.id, n: (focus?.n ?? 0) + 1 })}>
                  <span className="flex items-center justify-between gap-2">
                    <strong className="chip -ml-1 text-base text-white" style={{ background: color }}><Ambulance size={18} /> {s.plate}</strong>
                    <span className="flex gap-1" role="img" aria-label={`Obsazeno ${load} z ${CAPACITY} míst`}>
                      {Array.from({ length: CAPACITY }, (_, i) => <span key={i} className={`size-3 rounded-full ${i < load ? 'bg-go' : 'bg-line'}`} />)}
                    </span>
                  </span>
                  <span className="mt-3 block text-lg leading-snug font-semibold">{state}</span>
                  <span className="block text-dim">{s.driver_name}</span>
                  <span className={`block text-sm ${stale ? 'font-semibold text-red-800' : 'text-dim'}`}>{s.pos_at ? `Poloha ${ago(s.pos_at)}` : 'Poloha zatím nepřišla'}</span>
                </button>
              </li>
            ))}
            {unassigned.map((t) => (
              <li key={t.id}><button className="block w-full rounded-3xl bg-amber-100 p-5 text-left text-amber-950 transition hover:bg-amber-200" onClick={() => onEdit(t)}><strong className="text-lg">{t.pickup} bez řidiče</strong><span className="block">{t.from_name} → {t.to_name}</span><span className="mt-1 block font-semibold underline">Přidělit řidiče</span></button></li>
            ))}
            {live.length === 0 && <li className="card text-dim">Nikdo teď nemá zahájenou směnu. Vozidlo se tu objeví, jakmile ji řidič začne.</li>}
          </ul>
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="grid-table">
            <thead><tr><th>Vozidlo</th><th>Řidič</th><th>Stav</th><th>Osob</th><th>Další převoz</th><th>Poloha</th><th>Tachometr</th><th>Směna od</th><th></th></tr></thead>
            <tbody>
              {live.map(({ s, book, state, stale, load }) => {
                const n = next(s);
                return (
                  <tr key={s.id} data-testid="live-row">
                    <td className="font-semibold">{s.plate}</td><td>{s.driver_name}</td><td>{state}</td><td>{load}/{CAPACITY}</td>
                    <td>{n ? `${n.pickup} ${n.from_name}` : '–'}</td>
                    <td className={stale ? 'font-semibold text-red-800' : ''}>{s.pos_at ? ago(s.pos_at) : 'nepřišla'}{!stale && s.speed != null && `, ${Math.round(s.speed * 3.6)} km/h`}</td>
                    <td>{book.odometer?.toLocaleString('cs-CZ')} km</td><td>{hm(s.started_at)}</td>
                    <td><button className="btn-plain" onClick={() => setClosing(s)}>Uzavřít směnu</button></td>
                  </tr>
                );
              })}
              {parked.map((v) => <tr key={v.id} className="text-dim"><td className="font-semibold">{v.plate}</td><td colSpan={8}>mimo službu</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
      {closing && <CloseShift shift={closing} onClose={() => setClosing(null)} onSaved={onReload} />}
    </div>
  );
}

const Tile = ({ icon, name, value, alert }: { icon: React.ReactNode; name: string; value: React.ReactNode; alert?: boolean }) => (
  <p className={`flex min-w-40 flex-1 items-center gap-3 rounded-3xl px-4 py-3 shadow-card ${alert ? 'bg-amber-100 text-amber-950' : 'bg-white'}`}>
    <span className={`grid size-11 shrink-0 place-items-center rounded-2xl ${alert ? 'bg-amber-200' : 'bg-fog text-dim'}`}>{icon}</span>
    <span><span className="block text-sm font-semibold opacity-75">{name}</span><strong className="block text-2xl leading-tight font-bold tracking-tight">{value}</strong></span>
  </p>
);

function CloseShift({ shift, onClose, onSaved }: { shift: Live; onClose: () => void; onSaved: () => void }) {
  const book = replay(shift.events);
  const [odometer, setOdometer] = useState(String(book.odometer ?? ''));
  const [place, setPlace] = useState(book.place);
  const { submit, busy, error } = useSubmit(async () => {
    await api(`shifts/${shift.id}/close`, { odometer: Number(odometer), place });
    onSaved();
    onClose();
  });
  return (
    <Modal title={`Uzavřít směnu ${shift.plate}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <p>Použijte, když ji {shift.driver_name} nemůže uzavřít v aplikaci (vybitý tablet, zapomenuté odstavení vozidla).</p>
        <Label text="Stav tachometru (km)"><input className="field" type="number" required min={book.odometer ?? 0} max={9999999} value={odometer} onChange={(e) => setOdometer(e.target.value)} /></Label>
        <Label text="Kde vozidlo stojí"><input className="field" required value={place} onChange={(e) => setPlace(e.target.value)} /></Label>
        <ErrorBox text={error} />
        <button className="btn-brand" disabled={busy}>Uzavřít směnu</button>
      </form>
    </Modal>
  );
}

function TransportTable({ list, data, onEdit }: { list: Transport[] | undefined; data: Overview; onEdit: (t: Transport) => void }) {
  const [driver, setDriver] = useState('');
  if (!list) return <p className="card">Načítám…</p>;
  const rows = list.filter((t) => !driver || (driver === 'none' ? !t.driver_id : t.driver_id === driver));
  return (
    <div className="card overflow-x-auto">
      <label className="mb-3 flex max-w-xs items-center gap-2">
        Řidič
        <select className="field" value={driver} onChange={(e) => setDriver(e.target.value)}>
          <option value="">Všichni</option>
          <option value="none">Nepřidělené</option>
          {data.users.filter((u) => u.role === 'ridic').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </label>
      <table className="grid-table">
        <thead><tr><th>Čas</th><th>Odkud</th><th>Kam</th><th>Tam</th><th>Pacient</th><th>Poznámka</th><th>Řidič</th><th>Stav</th><th></th></tr></thead>
        <tbody>
          {rows.map((t) => {
            const over = t.driver_id && t.status !== 'cancelled' && t.status !== 'failed' ? peakLoad(t, list) : 0;
            return (
              <tr key={t.id} className={`transition hover:bg-slate-50 ${t.status === 'cancelled' ? 'text-dim line-through' : ''}`} data-testid="row" data-status={t.status}>
                <td className="text-lg font-bold">{t.pickup}</td><td>{t.from_name}</td><td>{t.to_name}</td><td>{t.arrive_by ?? '–'}</td>
                <td>{t.patient}{list.some((x) => x.trip_id === t.trip_id && x.id !== t.id) && <span className="block text-sm font-semibold text-sky-800">Společná cesta C{t.trip_id}</span>}{t.phone && <span className="block text-sm">{t.phone}</span>}</td>
                <td>{details(t)}{t.note && <span className="block text-sm">{t.note}</span>}</td>
                <td>{t.driver_name ?? '–'}{over > CAPACITY && <span className="block text-sm font-semibold text-red-800">Přes kapacitu: {over} osob</span>}</td>
                <td>
                  <StatusChip status={t.status} />
                  {t.cancelled_at && t.status !== 'cancelled' && <span className="block text-sm font-semibold text-red-800">odvezen přes zrušení</span>}
                  {t.status === 'failed' && <span className="block text-sm">{t.failed_note}</span>}
                </td>
                <td>{!t.cancelled_at && <button className="btn-plain" onClick={() => onEdit(t)}>Upravit</button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && <p className="py-4">Žádné převozy.</p>}
    </div>
  );
}

function LogbookPage({ day, setDay, data }: { day: string; setDay: (d: string) => void; data: DayData | undefined }) {
  return (
    <div className="space-y-4">
      <div className="no-print flex justify-between"><DayPicker day={day} onChange={setDay} /><button className="btn-plain" onClick={() => print()}><Printer size={18} /> Vytisknout</button></div>
      {data?.shifts.map((s) => (
        <section key={s.id} className="card break-inside-avoid space-y-3" data-testid="shift">
          <h2 className="text-lg font-bold">{s.plate}, {s.driver_name}, {czDay(day)}</h2>
          <LogbookTable shift={s} transports={data.transports} />
          {s.events.filter((e) => e.kind === 'shift_end' && e.note).map((e) => <p key={e.id} className="text-sm text-dim">{e.note}</p>)}
        </section>
      ))}
      {data?.shifts.length === 0 && <p className="card">V tento den nebyla žádná směna.</p>}
    </div>
  );
}

function MessageForm({ data, onClose }: { data: Overview; onClose: () => void }) {
  const [driver, setDriver] = useState('');
  const [text, setText] = useState('');
  const { submit, busy, error } = useSubmit(async () => {
    await api('messages', { driver_id: driver || null, text });
    onClose();
  });
  return (
    <Modal title="Zpráva řidičům" onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Label text="Komu">
          <select className="field" value={driver} onChange={(e) => setDriver(e.target.value)}>
            <option value="">Všem řidičům</option>
            {data.users.filter((u) => u.role === 'ridic' && u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Label>
        <Label text="Zpráva"><textarea className="field py-2" rows={3} required maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} /></Label>
        <ErrorBox text={error} />
        <button className="btn-brand" disabled={busy}>Odeslat</button>
      </form>
    </Modal>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
