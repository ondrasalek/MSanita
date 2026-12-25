import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { errorText } from './api.ts';
import { people, replay } from './logbook.ts';
import { addDays, hm, hm5, pragueDay } from './time.ts';
import { STATUS, type Shift, type Status, type Transport } from './types.ts';

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-label={title}
      className={`mx-auto mt-auto mb-0 max-h-[94dvh] w-full max-w-none overflow-y-auto rounded-t-3xl bg-white p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-ink shadow-2xl sm:m-auto sm:rounded-3xl ${wide ? 'sm:max-w-4xl' : 'sm:max-w-lg'}`}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 className="pt-1.5 text-2xl font-bold tracking-tight">{title}</h2>
        <button type="button" className="btn size-12 shrink-0 bg-fog px-0 hover:bg-line" onClick={onClose} aria-label="Zavřít"><X size={22} /></button>
      </div>
      {children}
    </dialog>
  );
}

export const Label = ({ text, children }: { text: string; children: ReactNode }) => (
  <label className="block">
    <span className="mb-1 block text-sm font-semibold text-dim">{text}</span>
    {children}
  </label>
);

export const ErrorBox = ({ text }: { text: string }) =>
  text ? <p role="alert" className="rounded-lg bg-red-100 px-3 py-2 text-red-900">{text}</p> : null;

/** Formulář s odesláním, blokací dvojkliku a zobrazením chyby. */
export function useSubmit(action: () => Promise<unknown>) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return { submit, busy, error };
}

export function LoginForm({ title, hint, onLogin }: { title: string; hint?: string; onLogin: (login: string, password: string) => Promise<unknown> }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const { submit, busy, error } = useSubmit(() => onLogin(login.trim(), password));
  return (
    <form onSubmit={submit} className="mx-auto w-full max-w-sm space-y-4 text-left text-ink">
      <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
      <Label text="Přihlašovací jméno">
        <input className="field" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" required />
      </Label>
      <Label text="Heslo">
        <input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
      </Label>
      <ErrorBox text={error} />
      <button className="btn-brand w-full text-lg" disabled={busy}>Přihlásit</button>
      {hint && <p className="text-sm text-dim">{hint}</p>}
    </form>
  );
}

export function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <time className="whitespace-nowrap">
      {now.toLocaleTimeString('cs-CZ', { timeZone: 'Europe/Prague' })} / {now.toLocaleDateString('cs-CZ', { timeZone: 'Europe/Prague' })}
    </time>
  );
}

const km = (n: number) => n.toLocaleString('cs-CZ');

export function LogbookTable({ shift, transports }: { shift: Shift; transports: Transport[] }) {
  const book = replay(shift.events);
  const of = (ids: string[]) => ids.map((id) => transports.find((t) => t.id === id)).filter((t) => t !== undefined);
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="grid-table">
          <thead>
            <tr>
              <th>Výjezd</th><th>Příjezd</th><th>Odkud</th><th>Kam</th><th>Pacient</th><th>Pojišťovna</th>
              <th className="text-right">km</th><th className="text-right">Stav tach.</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={7} className="text-dim">Začátek směny</td>
              <td className="text-right">{book.startOdometer != null && km(book.startOdometer)}</td>
            </tr>
            {book.legs.map((leg, i) => (
              <tr key={i} data-testid="leg">
                <td>{hm5(leg.departAt)}</td>
                <td>{hm5(leg.arriveAt)}</td>
                <td>{leg.from}</td>
                <td>{leg.to}</td>
                <td>{of(leg.onboard).map((t) => t.patient + (t.escorts ? ` +${t.escorts}` : '')).join(', ') || '–'}</td>
                <td>{of(leg.onboard).map((t) => t.insurer || '?').join(', ') || '–'}</td>
                <td className="text-right">{km(leg.km)}</td>
                <td className="text-right">{km(leg.odometer)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-2" data-testid="logbook-sum">
        <Sum name="Plné">{km(book.fullKm)} km</Sum>
        <Sum name="Prázdné">{km(book.emptyKm)} km</Sum>
        <Sum name="Převezeno osob">{people(book.boarded, transports)}, z toho pacientů {book.boarded.length}</Sum>
        <Sum name="Směna">
          {hm(shift.started_at)} – {book.endedAt ? hm(book.endedAt) : 'probíhá'}
          {book.endedAt && pragueDay(book.endedAt) !== pragueDay(shift.started_at) ? ' (další den)' : ''}
        </Sum>
      </dl>
    </div>
  );
}

const Sum = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-dim">{name}</dt>
    <dd className="font-semibold">{children}</dd>
  </div>
);

export function DayPicker({ day, onChange }: { day: string; onChange: (d: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      <button className="btn-plain px-3" onClick={() => onChange(addDays(day, -1))} aria-label="Předchozí den"><ChevronLeft size={20} /></button>
      <input type="date" className="field w-auto" aria-label="Den" value={day} onChange={(e) => e.target.value && onChange(e.target.value)} />
      <button className="btn-plain px-3" onClick={() => onChange(addDays(day, 1))} aria-label="Další den"><ChevronRight size={20} /></button>
    </div>
  );
}

export const Logo = ({ size = 40 }: { size?: number }) => <img src={`${import.meta.env.BASE_URL}icon.svg`} width={size} height={size} alt="" className="rounded-[28%]" />;

/** Přihlašovací obrazovka: značka s trasou převozu a formulář. */
export function Welcome({ claim, children }: { claim: string; children: ReactNode }) {
  return (
    <main className="grid h-full grid-rows-[auto_1fr] bg-ink md:grid-cols-[1.1fr_1fr] md:grid-rows-1">
      <div className="relative overflow-hidden p-6 text-white md:flex md:flex-col md:justify-between md:p-12">
        <svg viewBox="0 0 600 600" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full" aria-hidden="true">
          <g fill="none" stroke="#1c2e48" strokeWidth="14" strokeLinecap="round">
            <path d="M-20 130 180 190 330 90 620 160M180 190 150 420-20 480M150 420 390 470 620 400M330 90 390 470 360 620M390 280 620 290" />
          </g>
          <g className="max-md:hidden" transform="translate(130 -20)">
            <path d="M60 330 260 370 260 230 208 150" fill="none" stroke="#d81f2a" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="60" cy="330" r="11" fill="#fff" />
            <circle cx="208" cy="150" r="17" fill="#d81f2a" stroke="#fff" strokeWidth="6" />
          </g>
        </svg>
        <p className="relative flex items-center gap-3 text-2xl font-bold tracking-tight"><Logo size={48} /> MSANITA</p>
        <p className="relative mt-10 max-w-md text-3xl leading-tight font-bold tracking-tight text-balance md:mt-0 md:text-5xl">{claim}</p>
      </div>
      <div className="grid place-items-center rounded-t-3xl bg-white p-6 md:rounded-none md:rounded-l-3xl">{children}</div>
    </main>
  );
}

const CHIP: Record<Status, string> = {
  unassigned: 'bg-amber-100 text-amber-950', planned: 'bg-fog text-ink', enroute: 'bg-amber-100 text-amber-950', at_pickup: 'bg-amber-100 text-amber-950',
  onboard: 'bg-green-100 text-green-950', done: 'bg-blue-100 text-blue-950', failed: 'bg-red-100 text-red-900', cancelled: 'bg-red-100 text-red-900',
};
const DOT: Record<Status, string> = {
  unassigned: 'bg-amber-600', planned: 'bg-slate-500', enroute: 'bg-amber-600', at_pickup: 'bg-amber-600', onboard: 'bg-green-700', done: 'bg-blue-700', failed: 'bg-red-700', cancelled: 'bg-red-700',
};
export const StatusChip = ({ status }: { status: Status }) => (
  <span className={`chip ${CHIP[status]}`}><span className={`size-2 rounded-full ${DOT[status]}`} />{STATUS[status]}</span>
);
