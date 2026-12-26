import { useState } from 'react';
import { MapView, remoteMap } from '../../shared/map.tsx';
import { ago } from '../../shared/time.ts';
import type { Place, Vehicle } from '../../shared/types.ts';
import { ErrorBox, Label, Modal, useSubmit } from '../../shared/ui.tsx';
import { api, type Overview, type User } from './main.tsx';

type Edit = { kind: 'user'; item: Partial<User> } | { kind: 'vehicle'; item: Partial<Vehicle> } | { kind: 'place'; item: Partial<Place> };

export function Admin({ data, onSaved }: { data: Overview; onSaved: () => void }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const close = () => setEdit(null);
  const props = { data, onClose: close, onSaved };
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      <List title="Vozidla" onAdd={() => setEdit({ kind: 'vehicle', item: { active: true } })}>
        {data.vehicles.map((v) => <Row key={v.id} name={v.plate} detail={v.name} off={!v.active} onEdit={() => setEdit({ kind: 'vehicle', item: v })} />)}
      </List>
      {([['Řidiči', 'ridic'], ['Dispečeři', 'dispecink']] as const).map(([title, role]) => (
        <List key={role} title={title} onAdd={() => setEdit({ kind: 'user', item: { active: true, role } })}>
          {data.users.filter((u) => u.role === role).map((u) => <Row key={u.id} name={u.name} detail={`${u.login}${u.devices ? `, zařízení: ${u.devices}` : ''}`} off={!u.active} onEdit={() => setEdit({ kind: 'user', item: u })} />)}
        </List>
      ))}
      <List title="Místa" onAdd={() => setEdit({ kind: 'place', item: {} })}>
        {data.places.map((p) => <Row key={p.id} name={p.name} detail={p.address} onEdit={() => setEdit({ kind: 'place', item: p })} />)}
      </List>
      {edit?.kind === 'vehicle' && <VehicleForm item={edit.item} {...props} />}
      {edit?.kind === 'user' && <UserForm item={edit.item} {...props} />}
      {edit?.kind === 'place' && <PlaceForm item={edit.item} {...props} />}
    </div>
  );
}

const List = ({ title, onAdd, children }: { title: string; onAdd: () => void; children: React.ReactNode }) => (
  <section className="card">
    <div className="mb-2 flex items-center justify-between">
      <h2 className="text-lg font-bold">{title}</h2>
      <button className="btn-plain" aria-label={`Přidat: ${title}`} onClick={onAdd}>Přidat</button>
    </div>
    <ul className="divide-y divide-line">{children}</ul>
  </section>
);

const Row = ({ name, detail, off, onEdit }: { name: string; detail: string; off?: boolean; onEdit: () => void }) => (
  <li>
    <button className="w-full py-2 text-left hover:bg-slate-50" onClick={onEdit}>
      <span className="font-semibold">{name}</span> {off && <span className="text-sm text-red-800">(vypnuto)</span>}
      <span className="block text-sm text-dim">{detail}</span>
    </button>
  </li>
);

interface FormProps<T> { item: Partial<T>; data: Overview; onClose: () => void; onSaved: () => void }

const Active = ({ checked, onChange, text }: { checked: boolean; onChange: (v: boolean) => void; text: string }) => (
  <label className="flex min-h-11 items-center gap-2">
    <input type="checkbox" className="size-5" checked={checked} onChange={(e) => onChange(e.target.checked)} /> {text}
  </label>
);

function VehicleForm({ item, onClose, onSaved }: FormProps<Vehicle>) {
  const [v, setV] = useState({ id: item.id ?? null, plate: item.plate ?? '', name: item.name ?? '', active: item.active ?? true });
  const { submit, busy, error } = useSubmit(async () => {
    await api('vehicles', v);
    onSaved();
    onClose();
  });
  return (
    <Modal title={item.id ? 'Upravit vozidlo' : 'Nové vozidlo'} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Label text="SPZ"><input className="field" required value={v.plate} onChange={(e) => setV({ ...v, plate: e.target.value })} /></Label>
        <Label text="Popis"><input className="field" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Label>
        <Active text="V provozu" checked={v.active} onChange={(active) => setV({ ...v, active })} />
        <ErrorBox text={error} />
        <button className="btn-brand" disabled={busy}>Uložit</button>
      </form>
    </Modal>
  );
}

function UserForm({ item, data, onClose, onSaved }: FormProps<User>) {
  const [u, setU] = useState({ id: item.id ?? null, login: item.login ?? '', name: item.name ?? '', role: item.role ?? 'ridic', active: item.active ?? true, password: '' });
  const { submit, busy, error } = useSubmit(async () => {
    await api('users', u);
    onSaved();
    onClose();
  });
  // Obojí se potvrzuje druhým klepnutím.
  const [asked, setAsked] = useState('');
  const act = useSubmit(async (what: 'logout' | 'reset') => {
    if (asked !== what) return setAsked(what);
    await api(`users/${item.id}/${what}`, {});
    onSaved();
    onClose();
  });
  const factors = [item.passkeys ? `přístupové klíče: ${item.passkeys}` : '', item.totp ? 'kódy z aplikace' : ''].filter(Boolean).join(', ');
  return (
    <Modal title={item.id ? 'Upravit uživatele' : 'Nový uživatel'} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Label text="Jméno a příjmení"><input className="field" required value={u.name} onChange={(e) => setU({ ...u, name: e.target.value })} /></Label>
        <Label text="Role">
          <select className="field" value={u.role} disabled={!!item.id} onChange={(e) => setU({ ...u, role: e.target.value as User['role'] })}>
            <option value="ridic">Řidič</option>
            <option value="dispecink">Dispečer</option>
          </select>
        </Label>
        <Label text="Přihlašovací jméno"><input className="field" required autoComplete="off" autoCapitalize="none" value={u.login} onChange={(e) => setU({ ...u, login: e.target.value })} /></Label>
        {data.company.code && <p className="text-sm text-dim">Přihlašuje se jako <strong className="text-ink">{u.login || 'jméno'}@{data.company.code}</strong>.</p>}
        <Label text={item.id ? 'Nové heslo (prázdné = beze změny, jinak odhlásí všechna zařízení)' : 'Heslo (alespoň 12 znaků)'}>
          <input className="field" type="password" autoComplete="new-password" minLength={12} required={!item.id} value={u.password} onChange={(e) => setU({ ...u, password: e.target.value })} />
        </Label>
        <Active text="Účet je aktivní" checked={u.active} onChange={(active) => setU({ ...u, active })} />
        <ErrorBox text={error} />
        <button className="btn-brand" disabled={busy}>Uložit</button>
      </form>
      {item.id && (
        <section className="mt-6 space-y-3 border-t border-line pt-4">
          <h3 className="text-lg font-bold">Zařízení a ověření</h3>
          <p>Přihlášená zařízení: <strong>{item.devices}</strong>{item.last_seen_at && item.devices ? `, naposledy aktivní ${ago(item.last_seen_at)}` : ''}<br />Druhé ověření: <strong>{factors || 'nenastavené'}</strong></p>
          {item.role === 'ridic' && <p className="text-sm text-dim">Odhlášené zařízení smaže údaje o pacientech, jakmile se připojí k internetu.</p>}
          <p className="text-sm text-dim">Ztracené zařízení: vypněte účet, nebo nastavte nové heslo a zrušte druhé ověření. Samotné odhlášení nestačí, uložený přístupový klíč by ho znovu přihlásil.</p>
          <ErrorBox text={act.error} />
          <div className="flex flex-wrap gap-2">
            <button className="btn-plain" disabled={act.busy || !item.devices} onClick={() => act.submit('logout')}>{asked === 'logout' ? 'Opravdu odhlásit?' : 'Odhlásit všechna zařízení'}</button>
            {factors && item.id !== data.me.id && <button className="btn-plain text-red-800" disabled={act.busy} onClick={() => act.submit('reset')}>{asked === 'reset' ? 'Opravdu zrušit ověření a odhlásit?' : 'Zrušit druhé ověření'}</button>}
          </div>
        </section>
      )}
    </Modal>
  );
}

function PlaceForm({ item, data, onClose, onSaved }: FormProps<Place>) {
  const [p, setP] = useState({ id: item.id ?? null, name: item.name ?? '', address: item.address ?? '', lat: item.lat ?? null, lon: item.lon ?? null });
  const { submit, busy, error } = useSubmit(async () => {
    await api('places', p);
    onSaved();
    onClose();
  });
  const remove = useSubmit(async () => {
    await api(`places/${p.id}`, undefined, 'DELETE');
    onSaved();
    onClose();
  });
  return (
    <Modal title={item.id ? 'Upravit místo' : 'Nové místo'} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={submit}>
        <Label text="Název"><input className="field" required value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></Label>
        <Label text="Adresa"><input className="field" value={p.address} onChange={(e) => setP({ ...p, address: e.target.value })} /></Label>
        <p>{p.lat == null ? 'Klikněte do mapy, kde místo leží.' : 'Polohu změníte kliknutím do mapy.'}</p>
        <div className="h-72 overflow-hidden rounded-lg">
          <MapView
            source={data.map && remoteMap(data.map.url)}
            pins={p.lat != null && p.lon != null ? [{ id: 'p', lat: p.lat, lon: p.lon, label: p.name || 'Místo', color: '#dc2626' }] : []}
            onPick={(lat, lon) => setP((old) => ({ ...old, lat, lon }))}
          />
        </div>
        <ErrorBox text={error || remove.error} />
        <div className="flex justify-between">
          <button className="btn-brand" disabled={busy || p.lat == null}>Uložit</button>
          {item.id && <button type="button" className="btn-plain text-red-800" disabled={remove.busy} onClick={() => remove.submit()}>Smazat místo</button>}
        </div>
      </form>
    </Modal>
  );
}
