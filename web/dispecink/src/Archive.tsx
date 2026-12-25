import { Download, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText } from '../../shared/api.ts';
import { czDay, pragueDay } from '../../shared/time.ts';
import type { Transport } from '../../shared/types.ts';
import { ErrorBox, Label, StatusChip } from '../../shared/ui.tsx';
import { api, type User } from './main.tsx';

type Row = Pick<Transport, 'id' | 'trip_id' | 'status' | 'patient' | 'patient_code' | 'insurer' | 'from_name' | 'to_name' | 'day'> & {
  insured_no: string; departed: string | null; arrived: string | null; km: number | null; plate: string | null; driver_name: string | null; together: number;
};

/** Ukončené převozy za období nebo celá historie jednoho pacienta. Hledá se tlačítkem, každé zobrazení jde do protokolu. */
export function ArchivePage({ users }: { users: User[] }) {
  const today = pragueDay();
  const [f, setF] = useState({ from: `${today.slice(0, 8)}01`, to: today, q: '', driver: '', insurer: '' });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const change = (part: Partial<typeof f>) => setF((old) => ({ ...old, ...part }));
  const search = (filter: typeof f) => {
    const next = new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString();
    setQuery(next);
    setError('');
    api<Row[]>(`archive?${next}`).then(setRows, (e) => setError(errorText(e)));
  };
  const patient = (code: number) => {
    const filter = { from: '', to: '', q: `P${code}`, driver: '', insurer: '' };
    setF(filter);
    search(filter);
  };
  // eslint-disable-next-line
  useEffect(() => search(f), []);

  // Společná jízda se do součtu kilometrů vozidla nepočítá víckrát, proto součet za pacienty neuvádíme.
  const done = rows?.filter((r) => r.status === 'done').length ?? 0;
  return (
    <div className="space-y-4">
      <form className="card grid items-end gap-3 sm:grid-cols-3 xl:grid-cols-6" onSubmit={(e) => { e.preventDefault(); search(f); }}>
        <Label text="Od"><input type="date" className="field" value={f.from} onChange={(e) => change({ from: e.target.value })} /></Label>
        <Label text="Do"><input type="date" className="field" value={f.to} onChange={(e) => change({ to: e.target.value })} /></Label>
        <Label text="Pacient (ID, jméno, číslo pojištěnce)"><input className="field" value={f.q} onChange={(e) => change({ q: e.target.value })} /></Label>
        <Label text="Řidič">
          <select className="field" value={f.driver} onChange={(e) => change({ driver: e.target.value })}>
            <option value="">Všichni</option>
            {users.filter((u) => u.role === 'ridic').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </Label>
        <Label text="Pojišťovna"><input className="field" inputMode="numeric" pattern="[0-9]{3}" title="Tři číslice" placeholder="Všechny" value={f.insurer} onChange={(e) => change({ insurer: e.target.value })} /></Label>
        <button className="btn-brand"><Search size={18} /> Hledat</button>
      </form>
      <ErrorBox text={error} />
      {rows && (
        <div className="card overflow-x-auto">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <p>Převozů: <strong>{rows.length}</strong>, uskutečněných <strong>{done}</strong>{rows.length === 500 && ' (zobrazeno prvních 500, export obsahuje všechny)'}</p>
            <a className="btn-plain" href={`/api/dispecink/archive.csv?${query}`} download><Download size={18} /> Export uskutečněných (CSV)</a>
          </div>
          <table className="grid-table">
            <thead><tr><th>Datum</th><th>Cesta</th><th>Pacient</th><th>Pojišťovna</th><th>Odkud</th><th>Kam</th><th>Výjezd a příjezd</th><th>Km</th><th>Vozidlo a řidič</th><th>Stav</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-testid="archive">
                  <td className="whitespace-nowrap">{czDay(r.day)} {r.day.slice(0, 4)}</td>
                  <td>C{r.trip_id}{r.together > 1 && <span className="block text-sm text-sky-800">společně {r.together}</span>}</td>
                  <td>{r.patient}{r.patient_code && <button className="block min-h-8 text-sm text-blue-700 underline" onClick={() => patient(r.patient_code!)} aria-label={`Historie pacienta P${r.patient_code}`}>P{r.patient_code}</button>}</td>
                  <td>{r.insurer || '–'}{r.status === 'done' && !(r.insurer && r.insured_no) && <span className="block text-sm text-red-800">chybí {r.insurer ? 'číslo pojištěnce' : 'pojišťovna'}</span>}</td>
                  <td>{r.from_name}</td><td>{r.to_name}</td>
                  <td>{r.departed ?? '–'} – {r.arrived ?? '–'}</td>
                  <td>{r.km ?? '–'}</td>
                  <td>{r.plate ?? '–'}<span className="block text-sm">{r.driver_name}</span></td>
                  <td><StatusChip status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <p className="py-4">Nic nenalezeno.</p>}
        </div>
      )}
    </div>
  );
}
