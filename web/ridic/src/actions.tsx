import { Ambulance, ArrowRight, Flag, MapPin, MessageSquareText, Navigation, Phone, UserX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CAPACITY, people } from '../../shared/logbook.ts';
import { details, type Kind, type Transport } from '../../shared/types.ts';
import { hm } from '../../shared/time.ts';
import { ErrorBox, Label, Modal, StatusChip, useSubmit } from '../../shared/ui.tsx';
import { kmSince } from './gps.ts';
import { Navigate } from './navigate.tsx';
import { record, useStore, type MyTransport, type View } from './store.ts';

/** Krok, který potřebuje stav tachometru. Čas platí od stisku tlačítka, ne od potvrzení. */
interface Reading {
  kind: Kind;
  title: string;
  confirm: string;
  place: string;
  /** Všichni, kterých se krok týká. Prázdné = jízda bez pacienta. */
  transports?: Transport[];
  /** Místo může řidič změnit (odstavení vozidla). */
  editPlace?: boolean;
}

export function ReadingDialog({ v, step, onClose }: { v: View; step: Reading; onClose: () => void }) {
  const book = v.book!;
  const min = book.odometer ?? 0;
  const [at] = useState(() => new Date().toISOString());
  const [place, setPlace] = useState(step.place);
  const [odometer, setOdometer] = useState(String(min));
  const touched = useRef(false);
  const [gpsKm, setGpsKm] = useState(0);
  const since = v.current!.events.filter((e) => e.odometer != null).map((e) => e.at).sort().at(-1)!;

  useEffect(() => {
    void kmSince(v.current!.id, since).then((km) => {
      setGpsKm(km);
      // Jen dokud řidič nic nezadal, jeho hodnotu odhad nesmí přepsat.
      if (!touched.current) setOdometer(String(min + km));
    });
    // Odhad stačí jednou při otevření.
    // eslint-disable-next-line
  }, []);

  const value = Number(odometer);
  const group = step.transports ?? [];
  const tooLow = value < min;
  const load = step.kind === 'depart' ? people([...book.onboard, ...group.map((t) => t.id)], v.transports) : 0;
  const { submit, busy, error } = useSubmit(async () => {
    const event = { shift_id: v.current!.id, kind: step.kind, at, odometer: value, place };
    await record(...(group.length ? group.map((t) => ({ ...event, transport_id: t.id })) : [{ ...event, transport_id: null }]));
    onClose();
  });

  return (
    <Modal title={step.title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {group.map((t) => (
          <p key={t.id}>
            <strong>{t.patient}</strong>, {details(t)}
          </p>
        ))}
        {step.editPlace ? (
          <Label text="Místo">
            <PlaceInput value={place} onChange={setPlace} />
          </Label>
        ) : (
          <p>
            Místo: <strong>{place}</strong>
          </p>
        )}
        <p>
          Čas: <strong>{hm(at)}</strong>
        </p>
        <Label text="Stav tachometru (km)">
          <input
            className="field min-h-20 text-center text-4xl font-bold tracking-tight"
            inputMode="numeric"
            pattern="[0-9]{1,7}"
            required
            autoFocus
            value={odometer}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              touched.current = true;
              setOdometer(e.target.value);
            }}
          />
        </Label>
        <p className="text-slate-700" data-testid="km-delta">
          {tooLow ? '' : `Od posledního záznamu ${value - min || 0} km`}
          {gpsKm > 0 && `, podle GPS přibližně ${gpsKm} km`}
        </p>
        {tooLow && <ErrorBox text={`Poslední zapsaný stav je ${min} km, nižší hodnota nejde zadat.`} />}
        {load > CAPACITY && <ErrorBox text={`Ve voze bude ${load} osob, kapacita je ${CAPACITY}.`} />}
        <ErrorBox text={error} />
        <button className={`btn-step ${step.kind === 'arrive' ? 'bg-sea' : step.kind === 'shift_end' ? 'bg-brand' : 'bg-go'}`} disabled={busy || tooLow}>
          {step.confirm}
        </button>
      </form>
    </Modal>
  );
}

export function PlaceInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data } = useStore();
  return (
    <>
      <input className="field" list="places" value={value} onChange={(e) => onChange(e.target.value)} required autoComplete="off" />
      <datalist id="places">{data!.places.map((p) => <option key={p.id} value={p.name} />)}</datalist>
    </>
  );
}

/** Společná cesta: krok platí pro všechny, kdo jsou ve stejném stavu. Kdo nejede, toho řidič předem odhlásí. */
const together = (t: Transport, v: View) =>
  v.transports.filter((x) => x.id === t.id || (t.trip_id != null && x.trip_id === t.trip_id && x.actionable && x.status === t.status));

/** Tlačítka pro další krok převozu. */
export function TransportActions({ t, v }: { t: Transport; v: View }) {
  const [step, setStep] = useState<Reading | null>(null);
  const [failing, setFailing] = useState(false);
  if (!v.current) return <p className="text-slate-600">Převoz zahájíte po začátku směny.</p>;
  const mates = together(t, v);
  const read = (kind: Kind, title: string, confirm: string, place: string) => setStep({ kind, title, confirm, place, transports: mates });
  const waiting = t.status === 'planned' || t.status === 'enroute' || t.status === 'at_pickup';
  const departing = () => read('depart', 'Výjezd s pacientem', 'Zapsat výjezd', t.from_name);
  return (
    <div className="space-y-2">
      {t.status === 'planned' && (
        <button
          className="btn-step bg-ink hover:bg-ink-2"
          onClick={() => {
            const at = new Date().toISOString();
            void record(...mates.map((x) => ({ shift_id: v.current!.id, kind: 'enroute' as const, at, place: t.from_name, transport_id: x.id })));
          }}
        >
          <Navigation size={22} /> Vyrazit k pacientovi
        </button>
      )}
      {t.status === 'enroute' && (
        <button className="btn-step bg-ink hover:bg-ink-2" onClick={() => read('at_pickup', 'Jste u pacienta?', 'Potvrdit příjezd k pacientovi', t.from_name)}>
          <MapPin size={22} /> Jsem na místě
        </button>
      )}
      {t.status === 'at_pickup' && <button className="btn-step bg-go" onClick={departing}><Ambulance size={24} /> Výjezd</button>}
      {t.status === 'onboard' && (
        <button className="btn-step bg-sea" onClick={() => read('arrive', 'Dorazili jste do cíle?', 'Zapsat příjezd', t.to_name)}>
          <Flag size={22} /> Příjezd
        </button>
      )}
      {waiting && (
        <div className="flex gap-2">
          {t.status !== 'at_pickup' && <button className="btn flex-1 bg-green-100 text-green-950 hover:bg-green-200" onClick={departing}><Ambulance size={20} /> Výjezd</button>}
          <button className="btn flex-1 bg-fog px-2 whitespace-nowrap hover:bg-line" onClick={() => setFailing(true)}><UserX size={18} /> Pacient nejede</button>
        </div>
      )}
      {step && <ReadingDialog v={v} step={step} onClose={() => setStep(null)} />}
      {failing && <FailedDialog t={t} v={v} onClose={() => setFailing(false)} />}
    </div>
  );
}

function FailedDialog({ t, v, onClose }: { t: Transport; v: View; onClose: () => void }) {
  const [note, setNote] = useState('');
  const { submit, busy, error } = useSubmit(async () => {
    await record({ shift_id: v.current!.id, kind: 'failed', at: new Date().toISOString(), transport_id: t.id, note });
    onClose();
  });
  return (
    <Modal title="Převoz se neuskuteční" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Label text="Důvod (uvidí ho dispečink)">
          <input className="field" value={note} onChange={(e) => setNote(e.target.value)} required autoFocus placeholder="Pacient není doma" />
        </Label>
        <ErrorBox text={error} />
        <button className="btn-brand w-full" disabled={busy}>Nahlásit dispečinku</button>
      </form>
    </Modal>
  );
}

const STEPS = ['planned', 'enroute', 'at_pickup', 'onboard'];

export function TransportCard({ t, v, open, onToggle }: { t: MyTransport; v: View; open: boolean; onToggle?: () => void }) {
  const [lat, lon] = t.status === 'onboard' ? [t.to_lat, t.to_lon] : [t.from_lat, t.from_lon];
  const head = (
    <>
      <span className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2 text-3xl font-bold tracking-tight">
          {t.pickup}
          {t.arrive_by && <span className="flex items-center gap-1.5 text-lg font-medium text-dim"><ArrowRight size={16} aria-label="do" /> {t.arrive_by}</span>}
        </span>
        <StatusChip status={t.status} />
      </span>
      <span className={`mt-4 grid grid-cols-[1.25rem_1fr] gap-x-3 text-lg leading-6 font-semibold ${t.status === 'cancelled' ? 'text-dim line-through' : ''}`}>
        <span className="flex flex-col items-center pt-1"><span className="size-3.5 shrink-0 rounded-full border-4 border-go bg-white" /><span className="w-0.5 grow bg-line" /></span>
        <span className="pb-3">{t.from_name}</span>
        <span className="flex justify-center pt-1"><span className="size-3.5 rounded-[4px] bg-sea" /></span>
        <span>{t.to_name}</span>
      </span>
      <span className="mt-3 block text-dim">
        {t.mine ? <><strong className="text-ink">{t.patient}</strong>, {details(t)}</> : (t.driver_name ?? 'Bez řidiče')}
      </span>
    </>
  );
  return (
    <article className="card" data-testid="transport" data-status={t.status}>
      {onToggle ? <button className="block w-full rounded-xl text-left" onClick={onToggle} aria-expanded={open}>{head}</button> : head}
      {open && t.mine && (
        <div className="mt-4 space-y-3">
          {t.actionable && v.current && (
            <div className="flex gap-1.5" aria-hidden="true">
              {STEPS.map((s, i) => <span key={s} className={`h-1.5 flex-1 rounded-full ${i <= STEPS.indexOf(t.status) ? 'bg-go' : 'bg-line'}`} />)}
            </div>
          )}
          {t.note && <p className="flex gap-2.5 rounded-2xl bg-fog p-3"><MessageSquareText size={20} className="mt-0.5 shrink-0 text-dim" />{t.note}</p>}
          {t.actionable && t.cancelled_at && <ErrorBox text="Dispečink tento převoz mezitím zrušil. Domluvte se s ním." />}
          {t.failed_note && t.status === 'failed' && <p>Důvod: {t.failed_note}</p>}
          {t.actionable && together(t, v).length > 1 && <p className="rounded-2xl bg-sky-100 px-4 py-3 text-sky-950">Jede společně: {together(t, v).map((x) => x.patient).join(', ')}. Krok se zapíše všem.</p>}
          {t.actionable && <TransportActions t={t} v={v} />}
          {!t.actionable && t.status === 'onboard' && <p>Veze jiný řidič.</p>}
          <div className="flex gap-2">
            {t.phone && <a className="btn flex-1 border border-line px-3 hover:bg-fog" href={`tel:${t.phone.replaceAll(' ', '')}`} aria-label={`Zavolat ${t.phone}`}><Phone size={18} /> Zavolat</a>}
            {t.actionable && lat != null && lon != null && <Navigate lat={lat} lon={lon} />}
          </div>
          <p className="text-sm text-dim">Pojišťovna {t.insurer || 'neuvedena'}{t.phone && ` · tel. ${t.phone}`}</p>
        </div>
      )}
    </article>
  );
}
