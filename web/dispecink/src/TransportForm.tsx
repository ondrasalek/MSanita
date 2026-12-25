import { useEffect, useId, useState } from 'react';
import { CAPACITY, peakLoad } from '../../shared/logbook.ts';
import { MapView, remoteMap, type Pin } from '../../shared/map.tsx';
import { MOBILITY, type Mobility, type Transport } from '../../shared/types.ts';
import { ErrorBox, Label, Modal, useSubmit } from '../../shared/ui.tsx';
import { AuditList } from './Audit.tsx';
import { api, type Overview } from './main.tsx';

type Common = Pick<Transport, 'day' | 'pickup' | 'arrive_by' | 'from_name' | 'from_lat' | 'from_lon' | 'to_name' | 'to_lat' | 'to_lon' | 'driver_id'>;
type Patient = Pick<Transport, 'patient' | 'patient_id' | 'patient_code' | 'insured_no' | 'phone' | 'insurer' | 'mobility' | 'oxygen' | 'escorts' | 'note'>;

const empty = (day: string): Common => ({
  day, pickup: '', arrive_by: null, from_name: '', from_lat: null, from_lon: null, to_name: '', to_lat: null, to_lon: null, driver_id: null,
});
const nobody: Patient = { patient: '', patient_id: null, patient_code: null, insured_no: '', phone: '', insurer: '', mobility: 'sedici', oxygen: false, escorts: 0, note: '' };

const patientOf = ({ patient, patient_id, patient_code, insured_no, phone, insurer, mobility, oxygen, escorts, note }: Transport): Patient => ({
  patient, patient_id, patient_code, insured_no, phone, insurer, mobility, oxygen, escorts, note,
});

const INSURERS = ['111', '201', '205', '207', '209', '211', '213'];

export function TransportForm({ transport: opened, day, data, transports, onClose, onSaved }: {
  transport: Transport | null;
  day: string;
  data: Overview;
  transports: Transport[];
  onClose: () => void;
  onSaved: () => void;
}) {
  // Další pacient ve stejné cestě se zakládá jako nový převoz.
  const [joining, setJoining] = useState(false);
  const transport = joining ? null : opened;
  const [d, setD] = useState<Common>(opened ?? empty(day));
  const [patients, setPatients] = useState<Patient[]>([opened ? patientOf(opened) : nobody]);
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [history, setHistory] = useState(false);
  const change = (part: Partial<Common>) => setD((old) => ({ ...old, ...part }));
  const started = transport?.status === 'onboard' || transport?.status === 'done';

  const place = (side: 'from' | 'to', name: string) => {
    const known = data.places.find((p) => p.name === name);
    // Jiná adresa bez známé polohy nesmí zdědit souřadnice té předchozí.
    change({ [`${side}_name`]: name, [`${side}_lat`]: known?.lat ?? null, [`${side}_lon`]: known?.lon ?? null });
  };

  const load = d.driver_id && d.pickup ? peakLoad({ ...d, escorts: patients.reduce((n, p) => n + 1 + p.escorts, -1), id: transport?.id ?? '', status: 'planned' }, transports) : 0;
  const badOrder = !!d.arrive_by && d.arrive_by < d.pickup;

  const { submit, busy, error } = useSubmit(async () => {
    if (transport) await api(`transports/${transport.id}/${transport.version}`, { ...d, ...patients[0] }, 'PUT');
    else await api('transports', patients.map((p) => ({ ...d, ...p, trip_id: joining ? opened!.trip_id : null })));
    onSaved();
    onClose();
  });
  const cancel = useSubmit(async () => {
    if (!confirming) return setConfirming(true);
    await api(`transports/${transport!.id}/${transport!.version}`, undefined, 'DELETE');
    onSaved();
    onClose();
  });

  const mates = transport ? transports.filter((t) => t.trip_id === transport.trip_id && t.id !== transport.id && t.status !== 'cancelled').length : 0;

  const pins: Pin[] = [];
  if (d.from_lat != null && d.from_lon != null) pins.push({ id: 'from', lat: d.from_lat, lon: d.from_lon, label: d.from_name || 'Odkud', color: '#15803d' });
  if (d.to_lat != null && d.to_lon != null) pins.push({ id: 'to', lat: d.to_lat, lon: d.to_lon, label: d.to_name || 'Kam', color: '#1d4ed8' });

  const address = (side: 'from' | 'to', label: string) => (
    <div>
      <Label text={label}>
        <input className="field" list="places" required autoComplete="off" value={d[`${side}_name`]} onChange={(e) => place(side, e.target.value)} />
      </Label>
      <button type="button" className="min-h-8 text-sm text-blue-700 underline" onClick={() => setPicking(picking === side ? null : side)}>
        {d[`${side}_lat`] != null ? 'Poloha je zadaná, upravit na mapě' : 'Určit polohu na mapě (nepovinné)'}
      </button>
    </div>
  );

  return (
    <Modal title={transport ? 'Upravit převoz' : joining ? `Další pacient do cesty C${opened!.trip_id}` : 'Nový převoz'} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        <datalist id="places">{data.places.map((p) => <option key={p.id} value={p.name}>{p.address}</option>)}</datalist>
        <div className="grid gap-4 sm:grid-cols-3">
          <Label text="Den"><input type="date" className="field" required value={d.day} onChange={(e) => change({ day: e.target.value })} /></Label>
          <Label text="Čas vyzvednutí"><input type="time" className="field" required value={d.pickup} onChange={(e) => change({ pickup: e.target.value })} /></Label>
          <Label text="Čas příjezdu do cíle"><input type="time" className="field" value={d.arrive_by ?? ''} onChange={(e) => change({ arrive_by: e.target.value || null })} /></Label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {address('from', 'Odkud')}
          {address('to', 'Kam')}
        </div>
        {picking && (
          <div>
            <p className="mb-1">Klikněte do mapy: {picking === 'from' ? 'místo vyzvednutí' : 'cíl převozu'}.</p>
            <div className="h-72 overflow-hidden rounded-lg">
              <MapView source={data.map && remoteMap(data.map.url)} pins={pins} onPick={(lat, lon) => change({ [`${picking}_lat`]: lat, [`${picking}_lon`]: lon })} />
            </div>
          </div>
        )}
        {mates > 0 && <p className="rounded-lg bg-sky-100 px-3 py-2 text-sky-950">Společná cesta C{transport!.trip_id}, dalších pacientů: {mates}. Čas, místa a řidič se změní všem, kdo ještě nevyjeli.</p>}
        {patients.map((p, i) => (
          <PatientFields
            key={i}
            p={p}
            legend={patients.length > 1 ? `Pacient ${i + 1}` : ''}
            onChange={(part) => setPatients((old) => old.map((x, n) => (n === i ? { ...x, ...part } : x)))}
            onRemove={() => setPatients((old) => old.filter((_, n) => n !== i))}
          />
        ))}
        {!transport && <button type="button" className="btn-plain" onClick={() => setPatients([...patients, nobody])}>Přidat dalšího pacienta</button>}
        <Label text="Řidič">
          <select className="field" value={d.driver_id ?? ''} disabled={started} onChange={(e) => change({ driver_id: e.target.value || null })}>
            <option value="">Zatím nepřidělen</option>
            {data.users.filter((u) => u.role === 'ridic' && (u.active || u.id === d.driver_id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Label>
        {load > CAPACITY && <p role="status" className="rounded-lg bg-amber-200 px-3 py-2 text-amber-950">Řidič by měl v jednu chvíli ve voze {load} osob, kapacita je {CAPACITY}. Uložit to jde, zkontrolujte časy.</p>}
        {badOrder && <ErrorBox text="Příjezd do cíle je dřív než vyzvednutí." />}
        <ErrorBox text={error || cancel.error} />
        <div className="flex flex-wrap justify-between gap-3">
          <button className="btn-brand" disabled={busy || badOrder}>{transport ? 'Uložit změny' : patients.length > 1 ? 'Vytvořit společnou cestu' : 'Vytvořit převoz'}</button>
          {transport && !started && (
            <button type="button" className="btn-plain text-red-800" disabled={cancel.busy} onClick={() => cancel.submit()}>{confirming ? 'Opravdu zrušit převoz?' : 'Zrušit převoz'}</button>
          )}
        </div>
      </form>
      {transport && (
        <div className="mt-6 space-y-3 border-t border-line pt-4">
          <button className="btn-plain mr-3" onClick={() => { setPatients([nobody]); setJoining(true); }}>Přidat pacienta do této cesty</button>
          <button className="btn-plain" aria-expanded={history} onClick={() => setHistory(!history)}>Kdo převoz viděl a měnil</button>
          {history && <AuditList query={`transport=${transport.id}`} />}
        </div>
      )}
    </Modal>
  );
}

interface Card { id: string; code: number; name: string; insured_no: string; phone: string; insurer: string }

/** Údaje jednoho pacienta. Po výběru z evidence se převoz naváže na jeho kartu. */
function PatientFields({ p, legend, onChange, onRemove }: { p: Patient; legend: string; onChange: (part: Partial<Patient>) => void; onRemove: () => void }) {
  const id = useId();
  const [found, setFound] = useState<Card[]>([]);
  const search = p.patient_id ? '' : p.patient.trim();
  useEffect(() => {
    if (search.length < 2) return setFound([]);
    let current = true;
    const timer = setTimeout(() => api<Card[]>(`patients?q=${encodeURIComponent(search)}`).then((r) => current && setFound(r), () => {}), 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [search]);
  const option = (c: Card) => `P${c.code} ${c.name}`;
  const pick = (value: string) => {
    const card = found.find((c) => option(c) === value);
    onChange(card ? { patient: card.name, patient_id: card.id, patient_code: card.code, insured_no: card.insured_no, phone: card.phone, insurer: card.insurer } : { patient: value });
  };
  return (
    <fieldset className={legend ? 'space-y-4 rounded-2xl border border-line p-4' : 'space-y-4'}>
      {legend && <legend className="px-2 font-bold">{legend}</legend>}
      <datalist id={`${id}-patients`}>{found.map((c) => <option key={c.id} value={option(c)}>{c.insurer}</option>)}</datalist>
      {p.patient_id && (
        <p className="text-sm text-dim">
          Karta pacienta <strong className="text-ink">P{p.patient_code}</strong>, změny jména a kontaktů se uloží i do ní.{' '}
          <button type="button" className="min-h-8 text-blue-700 underline" onClick={() => onChange({ ...nobody })}>Vybrat jiného pacienta</button>
        </p>
      )}
        <div className="grid gap-4 sm:grid-cols-3">
          <Label text="Pacient"><input className="field" required list={`${id}-patients`} autoComplete="off" placeholder="Jméno nebo ID, např. P1001" value={p.patient} onChange={(e) => pick(e.target.value)} /></Label>
          <Label text="Číslo pojištěnce"><input className="field" inputMode="numeric" pattern="[0-9]{6}[ \/]?[0-9]{3,4}" title="9 nebo 10 číslic" value={p.insured_no ?? ''} onChange={(e) => onChange({ insured_no: e.target.value })} /></Label>
          <Label text="Telefon"><input className="field" type="tel" value={p.phone} onChange={(e) => onChange({ phone: e.target.value })} /></Label>
          <Label text="Kód pojišťovny">
            <input className="field" list={`${id}-insurers`} inputMode="numeric" pattern="[0-9]{3}" title="Tři číslice" value={p.insurer} onChange={(e) => onChange({ insurer: e.target.value })} />
            <datalist id={`${id}-insurers`}>{INSURERS.map((i) => <option key={i} value={i} />)}</datalist>
          </Label>
          <Label text="Pohyblivost">
            <select className="field" value={p.mobility} onChange={(e) => onChange({ mobility: e.target.value as Mobility })}>
              {Object.entries(MOBILITY).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </Label>
          <Label text="Počet osob doprovodu">
            <input className="field" type="number" min={0} max={3} required value={p.escorts} onChange={(e) => onChange({ escorts: e.target.valueAsNumber || 0 })} />
          </Label>
          <label className="flex min-h-11 items-center gap-2 self-end">
            <input type="checkbox" className="size-5" checked={p.oxygen} onChange={(e) => onChange({ oxygen: e.target.checked })} /> Potřebuje kyslík
          </label>
        </div>
        <Label text="Poznámka pro řidiče"><input className="field" value={p.note} onChange={(e) => onChange({ note: e.target.value })} /></Label>
      {legend && <button type="button" className="btn-plain" onClick={onRemove}>Odebrat pacienta</button>}
    </fieldset>
  );
}
