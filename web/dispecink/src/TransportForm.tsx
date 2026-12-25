import { useState } from 'react';
import { CAPACITY, peakLoad } from '../../shared/logbook.ts';
import { MapView, remoteMap, type Pin } from '../../shared/map.tsx';
import { MOBILITY, type Mobility, type Transport } from '../../shared/types.ts';
import { ErrorBox, Label, Modal, useSubmit } from '../../shared/ui.tsx';
import { AuditList } from './Audit.tsx';
import { api, type Overview } from './main.tsx';

type Draft = Pick<
  Transport,
  'day' | 'pickup' | 'arrive_by' | 'from_name' | 'from_lat' | 'from_lon' | 'to_name' | 'to_lat' | 'to_lon' | 'patient' | 'phone' | 'insurer' | 'mobility' | 'oxygen' | 'escorts' | 'note' | 'driver_id'
>;

const empty = (day: string): Draft => ({
  day, pickup: '', arrive_by: null, from_name: '', from_lat: null, from_lon: null, to_name: '', to_lat: null, to_lon: null,
  patient: '', phone: '', insurer: '', mobility: 'sedici', oxygen: false, escorts: 0, note: '', driver_id: null,
});

const INSURERS = ['111', '201', '205', '207', '209', '211', '213'];

export function TransportForm({ transport, day, data, transports, onClose, onSaved }: {
  transport: Transport | null;
  day: string;
  data: Overview;
  transports: Transport[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [d, setD] = useState<Draft>(transport ?? empty(day));
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [history, setHistory] = useState(false);
  const change = (part: Partial<Draft>) => setD((old) => ({ ...old, ...part }));
  const started = transport?.status === 'onboard' || transport?.status === 'done';

  const place = (side: 'from' | 'to', name: string) => {
    const known = data.places.find((p) => p.name === name);
    // Jiná adresa bez známé polohy nesmí zdědit souřadnice té předchozí.
    change({ [`${side}_name`]: name, [`${side}_lat`]: known?.lat ?? null, [`${side}_lon`]: known?.lon ?? null });
  };

  const load = d.driver_id && d.pickup ? peakLoad({ ...d, id: transport?.id ?? '', status: 'planned' }, transports) : 0;
  const badOrder = !!d.arrive_by && d.arrive_by < d.pickup;

  const { submit, busy, error } = useSubmit(async () => {
    if (transport) await api(`transports/${transport.id}/${transport.version}`, d, 'PUT');
    else await api('transports', d);
    onSaved();
    onClose();
  });
  const cancel = useSubmit(async () => {
    if (!confirming) return setConfirming(true);
    await api(`transports/${transport!.id}/${transport!.version}`, undefined, 'DELETE');
    onSaved();
    onClose();
  });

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
    <Modal title={transport ? 'Upravit převoz' : 'Nový převoz'} onClose={onClose} wide>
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
        <div className="grid gap-4 sm:grid-cols-3">
          <Label text="Pacient"><input className="field" required value={d.patient} onChange={(e) => change({ patient: e.target.value })} /></Label>
          <Label text="Telefon"><input className="field" type="tel" value={d.phone} onChange={(e) => change({ phone: e.target.value })} /></Label>
          <Label text="Kód pojišťovny">
            <input className="field" list="insurers" inputMode="numeric" pattern="[0-9]{3}" title="Tři číslice" value={d.insurer} onChange={(e) => change({ insurer: e.target.value })} />
            <datalist id="insurers">{INSURERS.map((i) => <option key={i} value={i} />)}</datalist>
          </Label>
          <Label text="Pohyblivost">
            <select className="field" value={d.mobility} onChange={(e) => change({ mobility: e.target.value as Mobility })}>
              {Object.entries(MOBILITY).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </Label>
          <Label text="Počet osob doprovodu">
            <input className="field" type="number" min={0} max={3} required value={d.escorts} onChange={(e) => change({ escorts: e.target.valueAsNumber || 0 })} />
          </Label>
          <label className="flex min-h-11 items-center gap-2 self-end">
            <input type="checkbox" className="size-5" checked={d.oxygen} onChange={(e) => change({ oxygen: e.target.checked })} /> Potřebuje kyslík
          </label>
        </div>
        <Label text="Poznámka pro řidiče"><input className="field" value={d.note} onChange={(e) => change({ note: e.target.value })} /></Label>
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
          <button className="btn-brand" disabled={busy || badOrder}>{transport ? 'Uložit změny' : 'Vytvořit převoz'}</button>
          {transport && !started && (
            <button type="button" className="btn-plain text-red-800" disabled={cancel.busy} onClick={() => cancel.submit()}>{confirming ? 'Opravdu zrušit převoz?' : 'Zrušit převoz'}</button>
          )}
        </div>
      </form>
      {transport && (
        <div className="mt-6 border-t border-line pt-4">
          <button className="btn-plain" aria-expanded={history} onClick={() => setHistory(!history)}>Kdo převoz viděl a měnil</button>
          {history && <AuditList query={`transport=${transport.id}`} />}
        </div>
      )}
    </Modal>
  );
}
