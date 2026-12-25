import { useEffect, useState } from 'react';
import { errorText } from '../../shared/api.ts';
import { czDay, pragueDay } from '../../shared/time.ts';
import { DayPicker, ErrorBox } from '../../shared/ui.tsx';
import { api, type User } from './main.tsx';

interface Entry { id: number; at: string; user_name: string | null; action: string; detail: string; day: string | null; ip: string; patient: string | null; transport: string | null }

export function AuditList({ query }: { query: string }) {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setRows(null);
    setError('');
    api<Entry[]>(`audit?${query}`).then((r) => current && setRows(r), (e) => current && setError(errorText(e)));
    return () => void (current = false);
  }, [query]);
  if (error) return <ErrorBox text={error} />;
  if (!rows) return <p className="py-3">Načítám…</p>;
  if (!rows.length) return <p className="py-3 text-dim">Žádné záznamy.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="grid-table">
        <thead><tr><th>Čas</th><th>Kdo</th><th>Co</th><th>Čeho se týká</th><th>IP adresa</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-testid="audit">
              <td className="whitespace-nowrap">{new Date(r.at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}</td>
              <td className="font-semibold">{r.user_name ?? 'neznámý účet'}</td>
              <td>{r.action}</td>
              <td>{r.transport ? `${r.patient}, ${r.transport}` : r.day ? czDay(r.day) : r.detail}</td>
              <td className="text-dim">{r.ip}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 500 && <p className="pt-3 text-dim">Zobrazeno posledních 500 záznamů, zužte výběr.</p>}
    </div>
  );
}

export function AuditPage({ users }: { users: User[] }) {
  const [day, setDay] = useState(pragueDay());
  const [user, setUser] = useState('');
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <DayPicker day={day} onChange={setDay} />
        <select className="field w-auto" aria-label="Uživatel" value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">Všichni uživatelé</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </div>
      <p className="text-dim">Opakované zobrazení téhož dne se zapisuje jednou za hodinu a po každé změně převozu. Historii jednoho pacienta najdete v detailu převozu.</p>
      <div className="card"><AuditList query={`day=${day}${user && `&user=${user}`}`} /></div>
    </div>
  );
}
