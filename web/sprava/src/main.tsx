import { Building2, LockKeyhole, LogOut, Plus } from 'lucide-react';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiError, client, errorText } from '../../shared/api.ts';
import { LoginForm, Security } from '../../shared/security.tsx';
import '../../shared/style.css';
import { ago } from '../../shared/time.ts';
import { ErrorBox, Label, Logo, Modal, useSubmit, Welcome } from '../../shared/ui.tsx';

const api = client('spravce');

interface Dispatcher { id: string; login: string; name: string; active: boolean; second: boolean }
interface Company { code: string; name: string; active: boolean; created: string; drivers: number; transports: number; last_seen_at: string | null; dispatchers: Dispatcher[] }
interface Data { me: { id: string; name: string }; companies: Company[] }

const loginOf = (c: Company, d: Dispatcher) => (c.code ? `${d.login}@${c.code}` : d.login);

function App() {
  const [data, setData] = useState<Data | null>(null);
  const [login, setLogin] = useState(false);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<Company | 'new' | null>(null);
  const [security, setSecurity] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api<Data>('companies'));
      setLogin(false);
      setError('');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setLogin(true);
      else setError(errorText(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  if (login) return <Welcome claim="Všechny firmy na jednom místě."><LoginForm title="Správa firem" api={api} onDone={load} /></Welcome>;
  if (!data) return <div className="p-6">{error ? <ErrorBox text={error} /> : 'Načítám…'}</div>;
  return (
    <div className="flex h-full flex-col bg-ink">
      <header className="flex flex-wrap items-center gap-3 p-4 text-white">
        <span className="mr-auto flex items-center gap-3 text-xl font-bold tracking-tight"><Logo size={38} /> MSANITA</span>
        <button className="btn px-4 text-slate-200 hover:bg-ink-2" onClick={() => setSecurity(true)}><LockKeyhole size={20} /> Zabezpečení</button>
        <button className="btn px-4 text-slate-200 hover:bg-ink-2" onClick={() => api('logout', {}).then(() => location.reload())}><LogOut size={20} /> Odhlásit</button>
      </header>
      <main className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded-t-3xl bg-fog p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-3xl font-bold tracking-tight">Firmy</h1>
          <button className="btn-brand" onClick={() => setEdit('new')}><Plus size={20} /> Nová firma</button>
        </div>
        <ErrorBox text={error} />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.companies.map((c) => (
            <button key={c.code} className={`card text-left transition hover:shadow-lg ${c.active ? '' : 'opacity-60'}`} data-testid="company" onClick={() => setEdit(c)}>
              <span className="flex items-center gap-3 text-xl font-bold"><Building2 className="shrink-0" /> {c.name}</span>
              <span className="mt-1 block text-dim">{c.code ? `kód ${c.code}` : 'bez přípony'}{!c.active && <strong className="text-red-800">, vypnutá</strong>}</span>
              <span className="mt-4 grid grid-cols-3 gap-2">
                <Figure n={c.dispatchers.filter((d) => d.active).length} text="dispečerů" /><Figure n={c.drivers} text="řidičů" /><Figure n={c.transports} text="převozů za 30 dní" />
              </span>
              <span className="mt-3 block text-sm text-dim">{c.last_seen_at ? `Naposledy aktivní ${ago(c.last_seen_at)}` : 'Zatím se nikdo nepřihlásil'}</span>
            </button>
          ))}
        </div>
      </main>
      {edit === 'new' && <NewCompany onClose={() => setEdit(null)} onSaved={load} />}
      {edit && edit !== 'new' && <EditCompany company={data.companies.find((c) => c.code === edit.code)!} onClose={() => setEdit(null)} onSaved={load} />}
      {security && <Modal title={data.me.name} onClose={() => setSecurity(false)}><Security api={api} /></Modal>}
    </div>
  );
}

const Figure = ({ n, text }: { n: number; text: string }) => <span><strong className="block text-2xl">{n}</strong><span className="text-sm text-dim">{text}</span></span>;

function NewCompany({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const [c, setC] = useState({ name: '', code: '', user_name: '', login: 'dispecer', password: '' });
  const field = (key: keyof typeof c) => ({ value: c[key], onChange: (e: { target: { value: string } }) => setC({ ...c, [key]: e.target.value }) });
  const { submit, busy, error } = useSubmit(async () => {
    await api('companies', c);
    await onSaved();
    onClose();
  });
  return (
    <Modal title="Nová firma" onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <Label text="Název firmy"><input className="field" required {...field('name')} /></Label>
        <Label text="Kód firmy (nejde později změnit)"><input className="field" required autoCapitalize="none" pattern="[a-z0-9]{2,20}" title="2 až 20 malých písmen bez diakritiky nebo číslic" {...field('code')} /></Label>
        <h3 className="text-lg font-bold">První dispečer</h3>
        <Label text="Jméno"><input className="field" required {...field('user_name')} /></Label>
        <Label text="Přihlašovací jméno"><input className="field" required autoCapitalize="none" autoComplete="off" pattern="[^@]+" title="Bez zavináče" {...field('login')} /></Label>
        <Label text="Počáteční heslo"><input className="field" type="password" required minLength={12} autoComplete="new-password" {...field('password')} /></Label>
        {c.code && c.login && <p>Přihlásí se jako <strong>{c.login}@{c.code}</strong>. Ostatní účty si firma založí sama.</p>}
        <ErrorBox text={error} />
        <button className="btn-brand w-full" disabled={busy}>Založit firmu</button>
      </form>
    </Modal>
  );
}

function EditCompany({ company, onClose, onSaved }: { company: Company; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(company.name);
  const [active, setActive] = useState(company.active);
  const [restoring, setRestoring] = useState<Dispatcher | null>(null);
  const [password, setPassword] = useState('');
  const [done, setDone] = useState('');
  const [added, setAdded] = useState<{ name: string; login: string; password: string } | null>(null);
  const add = useSubmit(async () => {
    await api('companies/dispatchers', { code: company.code, ...added! });
    setDone(`Hotovo. ${added!.name} se přihlásí jako ${added!.login.trim()}${company.code && `@${company.code}`}.`);
    setAdded(null);
    await onSaved();
  });
  const save = useSubmit(async () => {
    await api('companies/update', { code: company.code, name, active });
    await onSaved();
    onClose();
  });
  const restore = useSubmit(async () => {
    await api('companies/access', { code: company.code, user: restoring!.id, password });
    setDone(`Hotovo. ${restoring!.name} se přihlásí novým heslem a znovu si nastaví druhé ověření.`);
    setRestoring(null);
    setPassword('');
    await onSaved();
  });
  return (
    <Modal title={company.name} onClose={onClose}>
      <form className="space-y-4" onSubmit={save.submit}>
        <Label text="Název firmy"><input className="field" required value={name} onChange={(e) => setName(e.target.value)} /></Label>
        <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={active} onChange={(e) => setActive(e.target.checked)} /> Firma je aktivní</label>
        {company.active && !active && <p role="status" className="rounded-2xl bg-amber-100 px-4 py-3 text-amber-950">Nikdo z firmy se nepřihlásí a zařízení řidičů smažou údaje o pacientech. Data na serveru zůstanou.</p>}
        <ErrorBox text={save.error} />
        <button className="btn-brand" disabled={save.busy}>Uložit</button>
      </form>
      <section className="mt-6 space-y-3 border-t border-line pt-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold">Dispečeři</h3>
          <button className="btn-plain" onClick={() => { setAdded({ name: '', login: '', password: '' }); setRestoring(null); setDone(''); }}><Plus size={20} /> Přidat dispečera</button>
        </div>
        <ul className="divide-y divide-line">
          {company.dispatchers.map((d) => (
            <li key={d.id} className="flex items-center gap-3 py-2">
              <span className="flex-1"><strong>{d.name}</strong><span className="block text-sm text-dim">{loginOf(company, d)}{d.active ? '' : ', vypnutý'}{d.second ? '' : ', bez druhého ověření'}</span></span>
              <button className="btn-plain" onClick={() => { setRestoring(d); setAdded(null); setDone(''); }}>Obnovit přístup</button>
            </li>
          ))}
        </ul>
        {done && <p role="status" className="rounded-2xl bg-green-100 px-4 py-3 text-green-950">{done}</p>}
        {added && (
          <form className="space-y-3" onSubmit={add.submit}>
            <Label text="Jméno a příjmení"><input className="field" required value={added.name} onChange={(e) => setAdded({ ...added, name: e.target.value })} /></Label>
            <Label text="Přihlašovací jméno"><input className="field" required autoCapitalize="none" autoComplete="off" pattern="[^@]+" title="Bez zavináče" value={added.login} onChange={(e) => setAdded({ ...added, login: e.target.value })} /></Label>
            <Label text="Počáteční heslo (alespoň 12 znaků)"><input className="field" type="password" required minLength={12} autoComplete="new-password" value={added.password} onChange={(e) => setAdded({ ...added, password: e.target.value })} /></Label>
            <ErrorBox text={add.error} />
            <button className="btn-brand" disabled={add.busy}>Vytvořit dispečera</button>
          </form>
        )}
        {restoring && (
          <form className="space-y-3" onSubmit={restore.submit}>
            <p>Zruší druhé ověření, odhlásí všechna zařízení a nastaví nové heslo pro <strong>{loginOf(company, restoring)}</strong>. Firma to uvidí ve svém protokolu.</p>
            <Label text="Nové heslo"><input className="field" type="password" required minLength={12} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Label>
            <ErrorBox text={restore.error} />
            <button className="btn-brand" disabled={restore.busy}>Nastavit nové heslo</button>
          </form>
        )}
      </section>
    </Modal>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
