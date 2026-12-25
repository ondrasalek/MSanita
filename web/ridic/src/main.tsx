import { Bell, BookOpenText, CircleUserRound, Clock3, CloudOff, Download, House, LocateFixed, LocateOff, MapPinOff, RotateCcw, Route, Users, Wifi } from 'lucide-react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { people } from '../../shared/logbook.ts';
import { MapView, remoteMap, type Pin } from '../../shared/map.tsx';
import '../../shared/style.css';
import { ago, czDay, hm, pragueDay } from '../../shared/time.ts';
import type { Ev } from '../../shared/types.ts';
import { Clock, DayPicker, ErrorBox, Label, LogbookTable, Logo, Modal, useSubmit, Welcome } from '../../shared/ui.tsx';
import { ring, useAlarm } from '../../shared/alarm.ts';
import { LoginForm, Security } from '../../shared/security.tsx';
import { PlaceInput, ReadingDialog, TransportCard } from './actions.tsx';
import { useTracking } from './gps.ts';
import { IOS } from './navigate.tsx';
import { api, discardRejected, logout, record, signedIn, start, sync, updateMap, useStore, view, type View } from './store.ts';

type Page = 'home' | 'transports' | 'logbook';

function App() {
  const s = useStore();
  if (s.phase === 'loading') return <Screen>Načítám data ze zařízení…</Screen>;
  if (s.phase === 'blocked') return <Screen>Aplikace už běží v jiném okně. Zavřete ho a tady se otevře sama.</Screen>;
  if (s.phase === 'broken') return <Screen>Aplikaci nejde spustit. {s.error}</Screen>;
  if (!s.data) {
    return (
      <Welcome claim="Převozy, kniha jízd i mapa. Také bez signálu.">
        <div className="w-full space-y-4">
          {s.revoked && <p role="status" className="mx-auto max-w-sm rounded-2xl bg-amber-100 px-4 py-3 text-amber-950">Dispečink toto zařízení odhlásil. Údaje o pacientech jsou z něj smazané, neodeslané záznamy jízd počkají na vaše přihlášení.</p>}
          <LoginForm title="Přihlášení řidiče" hint="Po přihlášení se prohlížeč zeptá na polohu. Dispečink ji vidí jen během směny." api={api} onDone={signedIn} />
        </div>
      </Welcome>
    );
  }
  return <Main />;
}

const Screen = ({ children }: { children: React.ReactNode }) => (
  <main className="grid h-full place-content-center justify-items-center gap-5 bg-ink p-8 text-center text-xl text-balance text-white"><Logo size={72} />{children}</main>
);

function Main() {
  const s = useStore();
  const v = useMemo(() => view(s), [s]);
  const [page, setPage] = useState<Page>('home');
  const [bell, setBell] = useState(false);
  const [relogin, setRelogin] = useState(false);
  const [account, setAccount] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useTracking(v.current?.id, attempt);
  useAlarm(s.data!.notifications);
  const unread = s.data!.notifications.filter((n) => !n.read_at).length;

  return (
    <div className="flex h-full flex-col bg-ink">
      <header className="flex items-center gap-2 px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 text-white sm:gap-3 sm:px-5">
        <button className="btn min-w-0 justify-start rounded-2xl px-2 text-left hover:bg-ink-2" onClick={() => setAccount(true)}>
          <CircleUserRound size={30} strokeWidth={1.6} className="shrink-0" />
          <span className="min-w-0">
            <span className="block truncate leading-tight">{v.me.name}</span>
            <span className="block truncate text-sm leading-tight font-medium text-slate-300">
              {v.current ? `${v.current.plate} · ${v.book!.odometer?.toLocaleString('cs-CZ')} km` : 'mimo směnu'}
            </span>
          </span>
        </button>
        <span className={`chip ml-auto text-wrap ${s.online ? 'bg-ink-2 text-slate-100' : 'bg-amber-200 text-amber-950'}`} role="status" data-testid="connection">
          {s.online ? <Wifi size={16} className="shrink-0" /> : <CloudOff size={16} className="shrink-0" />}
          <span className={s.online && !v.unsent ? 'max-sm:sr-only' : ''}>{s.online ? 'Spojeno s dispečinkem' : 'Bez spojení, data jsou v zařízení'}</span>
          {v.unsent > 0 && <span>Čeká na odeslání: {v.unsent}</span>}
        </span>
        <span className="hidden text-sm text-slate-300 lg:block"><Clock /></span>
        <button className="btn relative size-12 shrink-0 bg-ink-2 px-0" onClick={() => setBell(true)} aria-label={`Oznámení, nepřečtených ${unread}`}>
          <Bell size={22} />
          {unread > 0 && <span className="absolute -top-1 -right-1 min-w-6 rounded-full bg-brand px-1.5 text-sm font-bold ring-2 ring-ink" data-testid="unread">{unread}</span>}
        </button>
      </header>

      <Banners onRelogin={() => setRelogin(true)} v={v} onLocate={() => setAttempt((n) => n + 1)} />

      <main key={page} className="min-h-0 flex-1 overflow-y-auto rounded-t-3xl bg-fog">
        {page === 'home' && <Home v={v} onLocate={() => setAttempt((n) => n + 1)} />}
        {page === 'transports' && <Transports v={v} />}
        {page === 'logbook' && <Logbook v={v} />}
      </main>

      <nav className="grid grid-cols-3 border-t border-line bg-white px-2 pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))]" aria-label="Hlavní">
        {([['home', 'Domů', House], ['transports', 'Převozy', Route], ['logbook', 'Kniha jízd', BookOpenText]] as const).map(([id, name, Icon]) => (
          <button key={id} className={`mx-auto flex min-h-14 w-full max-w-44 flex-col items-center justify-center gap-0.5 rounded-2xl text-sm font-semibold transition ${page === id ? 'bg-red-50 text-brand' : 'text-dim hover:bg-fog'}`} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
            <Icon size={24} strokeWidth={page === id ? 2.4 : 1.9} />
            {name}
          </button>
        ))}
      </nav>

      {bell && <Notifications onClose={() => setBell(false)} />}
      {relogin && (
        <Modal title="Přihlášení vypršelo" onClose={() => setRelogin(false)}>
          <LoginForm title={v.me.name} api={api} onDone={(me) => signedIn(me).then(() => setRelogin(false))} />
        </Modal>
      )}
      {account && <Account v={v} onClose={() => setAccount(false)} />}
    </div>
  );
}

function Banner({ icon, children, action, onClick }: { icon?: React.ReactNode; children: React.ReactNode; action?: string; onClick?: () => void }) {
  return (
    <div className="mx-3 mb-2 flex items-center gap-3 rounded-2xl bg-amber-100 py-2 pr-2 pl-4 text-amber-950 sm:mx-5" role="status">
      {icon && <span className="shrink-0 max-sm:hidden">{icon}</span>}
      <span className="min-w-0 flex-1 py-1 leading-snug">{children}</span>
      {action && <button className="btn min-h-11 shrink-0 bg-amber-950 px-4 text-white" onClick={onClick}>{action}</button>}
    </div>
  );
}

function Banners({ v, onRelogin, onLocate }: { v: View; onRelogin: () => void; onLocate: () => void }) {
  const s = useStore();
  const sw = useRegisterSW({
    // Tablet v autě běží celé dny, novou verzi proto hledáme i za běhu.
    onRegisteredSW: (_, r) => void setInterval(() => void r?.update().catch(() => {}), 3600_000),
  });
  const [mapLater, setMapLater] = useState('');
  const info = s.data!.map;
  const [update] = sw.needRefresh;
  return (
    <>
      {s.loginNeeded && <Banner action="Přihlásit" onClick={onRelogin}>Přihlášení vypršelo. Zapisovat můžete dál, odešle se to po přihlášení.</Banner>}
      {v.rejected.map((e) => (
        <Banner key={e.id} action="Rozumím" onClick={() => discardRejected(e.id)}>Záznam z {hm(e.at)} server nepřijal: {e.error} Dejte vědět dispečinku.</Banner>
      ))}
      {(s.gps === 'denied' || s.gps === 'coarse') && (
        <Banner icon={<MapPinOff size={22} />} action="Zkusit znovu" onClick={onLocate}>
          <strong>{s.gps === 'denied' ? 'Telefon polohu nepovolil.' : 'Poloha je příliš nepřesná.'}</strong>{' '}
          {!IOS
            ? 'Povolte přesnou polohu pro tuto stránku v prohlížeči i v nastavení zařízení.'
            : s.gps === 'denied'
              ? 'Nastavení → Soukromí a zabezpečení → Polohové služby → Weby v Safari → Při používání.'
              : 'Nastavení → Soukromí a zabezpečení → Polohové služby → Weby v Safari → zapnout Přesná poloha.'}
        </Banner>
      )}
      {update && <Banner action="Aktualizovat" onClick={() => sw.updateServiceWorker(true)}>Je připravená nová verze aplikace.</Banner>}
      {s.mapProgress != null ? (
        <Banner>
          <label className="flex items-center gap-3">
            Stahuji mapu {Math.round(s.mapProgress * 100)} %
            <progress className="grow" value={s.mapProgress} />
          </label>
        </Banner>
      ) : (
        info && s.online && info.version !== s.map?.version && mapLater !== info.version && (
          <Banner icon={<Download size={22} />} action={`Stáhnout ${Math.round(info.size / 1e6)} MB`} onClick={() => void updateMap()}>
            {s.map ? 'Nové mapové podklady' : 'Mapa pro jízdu bez signálu'} (verze {mapDate(info.version)}). {s.mapError}{' '}
            <button className="font-semibold underline" onClick={() => setMapLater(info.version)}>Později</button>
          </Banner>
        )
      )}
    </>
  );
}

const mapDate = (v: string) => `${Number(v.slice(6, 8))}. ${Number(v.slice(4, 6))}. ${v.slice(0, 4)}`;

const WIDE = matchMedia('(width >= 48rem)');

function Home({ v, onLocate }: { v: View; onLocate: () => void }) {
  const s = useStore();
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const today = pragueDay();
  const mine = v.transports.filter((t) => t.mine);
  const running = mine.filter((t) => t.actionable && t.status !== 'planned');
  const next = mine.filter((t) => t.status === 'planned' && t.day >= today).slice(0, running.length ? 1 : 2);
  const pins = useMemo(() => {
    const list: Pin[] = [];
    const point = (id: string, lat: number | null, lon: number | null, label: string, color: string) => lat != null && lon != null && list.push({ id, lat, lon, label, color });
    for (const t of running.length ? running : next.slice(0, 1)) {
      if (t.status !== 'onboard') point(`${t.id}-from`, t.from_lat, t.from_lon, t.from_name, '#0a7a48');
      point(`${t.id}-to`, t.to_lat, t.to_lon, t.to_name, '#1557d6');
    }
    if (s.position) list.push({ id: 'me', lat: s.position.lat, lon: s.position.lon, label: 'Moje poloha', color: '', me: true });
    return list;
    // Přepočítá se při každé změně dat, v.transports je po každé synchronizaci nové pole.
    // eslint-disable-next-line
  }, [v.transports, s.position]);
  const source = s.map?.source ?? (s.data!.map && remoteMap(s.data!.map.url));

  const nextCard = (t: (typeof next)[number], i: number) => (
    <div key={t.id} className="space-y-3">
      {i === 0 && (running.length > 0 || t === next[0]) && <h2 className="chip bg-white shadow-card">{t.day === today ? 'Další převoz' : `Další převoz ${czDay(t.day)}`}</h2>}
      <TransportCard t={t} v={v} open={!running.length && t === next[0]} />
    </div>
  );

  return (
    <div className="relative md:h-full">
      <div className="map-under-sheet sticky top-0 h-[38dvh] md:absolute md:inset-0 md:h-full">
        <MapView source={source} pins={pins} follow="me" padLeft={WIDE.matches ? 430 : 0} focus={focus} />
        <button
          className="btn absolute top-28 right-2.5 size-11 min-h-11 bg-white px-0 shadow-card"
          aria-label="Ukázat moji polohu"
          onClick={() => (s.gps === 'ok' ? setFocus({ id: 'me', n: (focus?.n ?? 0) + 1 }) : onLocate())}
        >
          {s.gps === 'ok' ? <LocateFixed size={22} className="text-sea" /> : <LocateOff size={22} className="text-dim" />}
        </button>
        {s.gps === 'waiting' && <span className="chip absolute top-3 left-3 bg-white shadow-card md:left-[28rem]">Zjišťuji polohu…</span>}
      </div>
      <div className="relative -mt-6 space-y-3 rounded-t-3xl bg-fog p-3 pb-6 md:absolute md:inset-y-0 md:left-0 md:mt-0 md:w-[27rem] md:overflow-y-auto md:rounded-none md:bg-transparent md:p-4">
        {!v.current && <StartShift />}
        {running.map((t) => <TransportCard key={t.id} t={t} v={v} open />)}
        {/* Převoz, který je na řadě, má hlavní tlačítko, proto je nad přehledem směny. */}
        {!running.length && next.slice(0, 1).map(nextCard)}
        {v.current && <Onboard v={v} />}
        {next.slice(running.length ? 0 : 1).map(nextCard)}
        {running.length + next.length === 0 && <p className="card">Máte hotovo. Další převoz se tu objeví, jakmile ho dispečink zadá.</p>}
        {v.current && <FreeRide v={v} />}
      </div>
    </div>
  );
}

const LABEL: Partial<Record<Ev['kind'], string>> = {
  enroute: 'odjezd', at_pickup: 'příjezd k pacientovi', depart: 'Výjezd', arrive: 'Příjezd', failed: 'Pacient nejede', free_arrive: 'příjezd bez pacienta',
};

function Onboard({ v }: { v: View }) {
  const book = v.book!;
  const undo = book.undoable;
  const [confirm, setConfirm] = useState(false);
  return (
    <section className="card grid grid-cols-2 gap-3">
      <Figure icon={<Users size={18} />} name="Ve voze" note={`pacientů ${book.onboard.length}`}><span data-testid="onboard">{people(book.onboard, v.transports)}</span></Figure>
      <Figure icon={<Clock3 size={18} />} name="Tuto směnu" note={`pacientů ${book.boarded.length}`}>{people(book.boarded, v.transports)}</Figure>
      {undo && <button className="btn col-span-2 bg-fog hover:bg-line" onClick={() => setConfirm(true)}><RotateCcw size={18} /> Vrátit krok: {LABEL[undo.kind]} {hm(undo.at)}</button>}
      {confirm && undo && (
        <Modal title="Vrátit poslední krok?" onClose={() => setConfirm(false)}>
          <p className="mb-4">Záznam „{LABEL[undo.kind]}“ z {hm(undo.at)} se zruší i v knize jízd.</p>
          <button
            className="btn-brand w-full"
            onClick={async () => {
              const at = new Date().toISOString();
              // Krok společné cesty je víc záznamů se stejným časem, vrátit se musí všechny.
              const same = v.current!.events.filter((e) => e.kind === undo.kind && e.at === undo.at);
              await record(...same.map((e) => ({ shift_id: v.current!.id, kind: 'undo' as const, at, ref_id: e.id })));
              setConfirm(false);
            }}
          >
            Vrátit krok
          </button>
        </Modal>
      )}
    </section>
  );
}

const Figure = ({ icon, name, note, children }: { icon: React.ReactNode; name: string; note: string; children: React.ReactNode }) => (
  <p>
    <span className="flex items-center gap-1.5 text-sm font-semibold text-dim">{icon} {name}</span>
    <strong className="text-4xl leading-tight font-bold tracking-tight">{children}</strong> <span className="text-dim">{note}</span>
  </p>
);

function StartShift() {
  const { data } = useStore();
  const [vehicle, setVehicle] = useState('');
  const [odometer, setOdometer] = useState('');
  const [place, setPlace] = useState('');
  const { submit, busy, error } = useSubmit(() =>
    record({ shift_id: crypto.randomUUID(), kind: 'shift_start', at: new Date().toISOString(), vehicle_id: vehicle, odometer: Number(odometer), place }),
  );
  return (
    <form className="card space-y-3" onSubmit={submit}>
      <h2 className="text-2xl font-bold tracking-tight">Začít směnu</h2>
      <Label text="Vozidlo">
        <select
          className="field"
          required
          value={vehicle}
          onChange={(e) => {
            setVehicle(e.target.value);
            const known = data!.vehicles.find((x) => x.id === e.target.value);
            setOdometer(known?.odometer?.toString() ?? '');
            setPlace(known?.place ?? '');
          }}
        >
          <option value="">Vyberte vozidlo</option>
          {data!.vehicles.map((x) => <option key={x.id} value={x.id}>{x.plate} {x.name}</option>)}
        </select>
      </Label>
      <Label text="Stav tachometru (km)">
        <input className="field" inputMode="numeric" pattern="[0-9]{1,7}" required value={odometer} onChange={(e) => setOdometer(e.target.value)} />
      </Label>
      <Label text="Kde vozidlo stojí"><PlaceInput value={place} onChange={setPlace} /></Label>
      <ErrorBox text={error} />
      <button className="btn-step bg-brand" disabled={busy}>Začít směnu</button>
    </form>
  );
}

function FreeRide({ v }: { v: View }) {
  const [open, setOpen] = useState(false);
  const [arriving, setArriving] = useState(false);
  const [place, setPlace] = useState('');
  const heading = v.book!.heading;
  if (heading && !heading.transport_id) {
    return (
      <section className="card space-y-3">
        <p>Jízda bez pacienta: <strong>{heading.place}</strong></p>
        <button className="btn-step bg-sea" onClick={() => setArriving(true)}>Příjezd na místo</button>
        {arriving && <ReadingDialog v={v} step={{ kind: 'free_arrive', title: 'Příjezd bez pacienta', confirm: 'Zapsat příjezd', place: heading.place }} onClose={() => setArriving(false)} />}
      </section>
    );
  }
  return (
    <>
      <button className="btn w-full bg-white shadow-card hover:bg-slate-50" onClick={() => setOpen(true)}>Jízda bez pacienta / na základnu</button>
      {open && (
        <Modal title="Kam jedete?" onClose={() => setOpen(false)}>
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              await record({ shift_id: v.current!.id, kind: 'enroute', at: new Date().toISOString(), place });
              setOpen(false);
            }}
          >
            <Label text="Cíl"><PlaceInput value={place} onChange={setPlace} /></Label>
            <button className="btn-brand w-full">Vyrazit</button>
          </form>
        </Modal>
      )}
    </>
  );
}

function Transports({ v }: { v: View }) {
  const [day, setDay] = useState(pragueDay());
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState('');
  const list = v.transports.filter((t) => t.day === day && (all || t.mine));
  const outside = Math.abs(Date.parse(day) - Date.parse(pragueDay())) > 7 * 86400_000;
  return (
    <div className="mx-auto max-w-3xl space-y-3 p-3 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DayPicker day={day} onChange={setDay} />
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-5" checked={all} onChange={(e) => setAll(e.target.checked)} /> Všichni řidiči
        </label>
      </div>
      {list.map((t) => (
        <TransportCard key={t.id} t={t} v={v} open={open === t.id} onToggle={() => setOpen(open === t.id ? '' : t.id)} />
      ))}
      {list.length === 0 && <p className="card">{outside ? 'V zařízení je plán na 7 dní zpět a dopředu.' : 'Na tento den nejsou žádné převozy.'}</p>}
    </div>
  );
}

function Logbook({ v }: { v: View }) {
  const [day, setDay] = useState(pragueDay(v.current?.started_at));
  const [ending, setEnding] = useState(false);
  const shifts = v.shifts.filter((s) => pragueDay(s.started_at) === day);
  return (
    <div className="mx-auto max-w-5xl space-y-3 p-3 pt-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <DayPicker day={day} onChange={setDay} />
        <button className="btn-plain" onClick={() => print()}>Vytisknout</button>
      </div>
      {shifts.map((s) => (
        <section key={s.id} className="card space-y-3">
          <h2 className="text-lg font-bold">Vozidlo {s.plate}, {s.driver_name}, {czDay(day)}</h2>
          <LogbookTable shift={s} transports={v.transports} />
          {s.id === v.current?.id && (
            <div className="no-print">
              <button className="btn-brand text-lg" disabled={v.book!.onboard.length > 0} onClick={() => setEnding(true)}>Odstavit vozidlo</button>
              {v.book!.onboard.length > 0 && <p className="mt-1 text-dim">Nejdřív zapište Příjezd u pacientů, kteří jsou ve voze.</p>}
            </div>
          )}
        </section>
      ))}
      {shifts.length === 0 && <p className="card">V tento den nemáte žádnou směnu.</p>}
      {ending && v.current && (
        <ReadingDialog v={v} step={{ kind: 'shift_end', title: 'Odstavit vozidlo a ukončit směnu', confirm: 'Uzavřít knihu jízd', place: v.book!.place, editPlace: true }} onClose={() => setEnding(false)} />
      )}
    </div>
  );
}

function Notifications({ onClose }: { onClose: () => void }) {
  const { data } = useStore();
  const close = () => {
    // Bez signálu zůstanou nepřečtená, označí se příště.
    if (data!.notifications.some((n) => !n.read_at)) void api('notifications/read', {}).then(() => sync(), () => {});
    onClose();
  };
  return (
    <Modal title="Oznámení" onClose={close}>
      <PushToggle />
      <ul className="mt-4 divide-y divide-line">
        {data!.notifications.map((n) => (
          <li key={n.id} className={`py-3 ${n.read_at ? '' : 'border-l-4 border-l-brand pl-3'}`}>
            <p className="flex justify-between gap-3"><strong>{n.title}</strong><span className="text-sm whitespace-nowrap text-dim">{ago(n.created_at)}</span></p>
            <p className="whitespace-pre-wrap">{n.body}</p>
          </li>
        ))}
        {data!.notifications.length === 0 && <li className="py-3">Zatím žádná oznámení.</li>}
      </ul>
      <button className="btn-plain mt-4 w-full" onClick={() => ring()}>Vyzkoušet zvuk</button>
    </Modal>
  );
}

function PushToggle() {
  const { data } = useStore();
  const [state, setState] = useState<'off' | 'busy' | 'on'>('off');
  const [error, setError] = useState('');
  if (!('PushManager' in window) || !navigator.serviceWorker) {
    return <p className="text-sm text-dim">Oznámení při zavřené aplikaci fungují až po přidání aplikace na plochu.</p>;
  }
  const enable = async () => {
    setError('');
    setState('busy');
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('v prohlížeči jsou zakázaná.');
      const registration = await navigator.serviceWorker.ready;
      // Některé prohlížeče bez služby Googlu neodpoví vůbec, ani chybou.
      const subscription = await Promise.race([
        registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: data!.push_key }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('služba prohlížeče neodpovídá.')), 15_000)),
      ]);
      await api('push', subscription.toJSON());
      setState('on');
    } catch (e) {
      setState('off');
      setError(`Oznámení se nepodařilo zapnout: ${(e as Error).message}`);
    }
  };
  return (
    <div className="space-y-2">
      <button className="btn-plain w-full" onClick={enable} disabled={state !== 'off'}>
        {{ off: 'Upozorňovat i při zavřené aplikaci', busy: 'Zapínám…', on: 'Upozornění jsou zapnutá' }[state]}
      </button>
      <ErrorBox text={error} />
    </div>
  );
}

function Account({ v, onClose }: { v: View; onClose: () => void }) {
  const s = useStore();
  const { submit, busy, error } = useSubmit(logout);
  const blocked = v.unsent > 0 || v.current;
  return (
    <Modal title={v.me.name} onClose={onClose}>
      <div className="space-y-4">
        <p>Mapa v zařízení: {s.map ? `verze ${mapDate(s.map.version)}` : 'není stažená'}</p>
        {v.current && <p>Před odhlášením ukončete směnu v Knize jízd tlačítkem Odstavit vozidlo.</p>}
        {v.unsent > 0 && <p>V zařízení čekají na odeslání {v.unsent} záznamy. Odhlásit se půjde, až se odešlou.</p>}
        {s.online && !s.loginNeeded && <Security api={api} />}
        <p className="text-dim">Odhlášení smaže ze zařízení údaje o pacientech.</p>
        <ErrorBox text={error} />
        <button className="btn-brand w-full" disabled={busy || !!blocked} onClick={() => submit()}>Odhlásit</button>
      </div>
    </Modal>
  );
}

void start();
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
