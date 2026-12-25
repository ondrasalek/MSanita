import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { KeyRound, Smartphone, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError, type client } from './api.ts';
import { ErrorBox, Label, useSubmit } from './ui.tsx';

type Api = ReturnType<typeof client>;
export interface Me { id: string; name: string }
type Next = Me | { next: 'totp' | 'enroll' };
interface Ceremony { id: string; options: never }
interface Factors { totp: boolean; passkeys: { id: string; name: string; created_at: string; last_used_at: string | null }[] }

/** Zrušení nebo vypršení systémového okna hlásí prohlížeč anglickou výjimkou. */
const ceremony = <T,>(run: () => Promise<T>) =>
  run().catch((e: Error) => {
    if (e.name === 'InvalidStateError') throw new ApiError(0, 'V tomto zařízení už klíč pro tento účet je.');
    throw new ApiError(0, 'Ověření klíčem se nedokončilo. Zkuste to znovu, nebo použijte jiný způsob.');
  });

async function passkeyLogin(api: Api) {
  const { id, options } = await api<Ceremony>('login/passkey/start', {});
  const credential = await ceremony(() => startAuthentication({ optionsJSON: options }));
  return api<Me>('login/passkey', { id, credential });
}

const deviceName = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Zařízení';
};

async function addPasskey(api: Api, password: string) {
  const { id, options } = await api<{ id: string; options: { authenticatorSelection?: object } }>('security/passkey/start', { password });
  // Klíč se musí umět nabídnout sám, bez zadání jména.
  const optionsJSON = { ...options, authenticatorSelection: { ...options.authenticatorSelection, residentKey: 'required', requireResidentKey: true } } as never;
  const credential = await ceremony(() => startRegistration({ optionsJSON }));
  return api<Me | undefined>('security/passkey', { id, credential, name: deviceName() });
}

const CodeInput = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
  <Label text="Kód z aplikace">
    <input className="field text-center text-3xl font-bold tracking-[0.3em]" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" title="Šest číslic" maxLength={6} required autoFocus value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))} />
  </Label>
);

/** Přihlášení včetně druhého ověření. `onDone` se zavolá, až je přihlášení úplné. */
export function LoginForm({ title, hint, api, onDone }: { title: string; hint?: string; api: Api; onDone: (me: Me) => Promise<unknown> }) {
  const [step, setStep] = useState<'password' | 'totp' | 'enroll'>('password');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const next = (r: Next) => ('next' in r ? setStep(r.next) : onDone(r));
  const byPassword = useSubmit(async () => {
    // jan@firma: podle kódu za zavináčem server vybere firmu.
    const name = login.trim();
    const code = name.includes('@') ? name.slice(name.lastIndexOf('@') + 1) : '';
    await next(await api<Next>(`login${code && `?firma=${encodeURIComponent(code)}`}`, { login: name, password }));
  });
  const byKey = useSubmit(async () => next(await passkeyLogin(api)));
  const byCode = useSubmit(async () => {
    try {
      await next(await api<Next>('login/totp', { code }));
    } finally {
      setCode('');
    }
  });
  const back = <button type="button" className="btn w-full hover:bg-fog" onClick={() => { setStep('password'); setPassword(''); }}>Zpět na přihlášení</button>;

  if (step === 'totp') {
    return (
      <form onSubmit={byCode.submit} className="mx-auto w-full max-w-sm space-y-4 text-left text-ink">
        <h1 className="text-3xl font-bold tracking-tight">Ověření</h1>
        <p>Otevřete ověřovací aplikaci a opište šestimístný kód pro MSANITA.</p>
        <CodeInput value={code} onChange={setCode} />
        <ErrorBox text={byCode.error} />
        <button className="btn-brand w-full text-lg" disabled={byCode.busy}>Potvrdit</button>
        {back}
      </form>
    );
  }
  if (step === 'enroll') {
    return (
      <div className="mx-auto w-full max-w-sm space-y-4 text-left text-ink">
        <h1 className="text-3xl font-bold tracking-tight">Zabezpečte svůj účet</h1>
        <p>Samotné heslo nestačí. Vyberte, čím se budete přihlašovat.</p>
        <AddFactor api={api} password="" onAdded={(me) => me && onDone(me)} />
        {back}
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-sm space-y-4 text-left text-ink">
      <form onSubmit={byPassword.submit} className="space-y-4">
        <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
        <Label text="Přihlašovací jméno">
          <input className="field" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" required />
        </Label>
        <Label text="Heslo">
          <input className="field" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Label>
        <ErrorBox text={byPassword.error || byKey.error} />
        <button className="btn-brand w-full text-lg" disabled={byPassword.busy || byKey.busy}>Přihlásit</button>
      </form>
      <button className="btn-plain w-full" disabled={byPassword.busy || byKey.busy} onClick={() => byKey.submit()}><KeyRound size={20} /> Použít přístupový klíč</button>
      {hint && <p className="text-sm text-dim">{hint}</p>}
    </div>
  );
}

function AddFactor({ api, password, onAdded }: { api: Api; password: string; onAdded: (me?: Me) => unknown }) {
  const [setup, setSetup] = useState<{ secret: string; url: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const key = useSubmit(async () => onAdded(await addPasskey(api, password)));
  const begin = useSubmit(async () => setSetup(await api('security/totp/start', { password })));
  const finish = useSubmit(async () => {
    try {
      const me = await api<Me | undefined>('security/totp', { code });
      setSetup(null);
      await onAdded(me);
    } finally {
      setCode('');
    }
  });
  if (setup) {
    return (
      <form className="space-y-4" onSubmit={finish.submit}>
        <p>Načtěte kód v ověřovací aplikaci (Hesla v iPhonu, Google Authenticator, 1Password…).</p>
        <img src={`data:image/png;base64,${setup.qr}`} alt="Kód QR pro ověřovací aplikaci" className="mx-auto size-48" />
        <p className="text-center"><a className="font-semibold text-blue-700 underline" href={setup.url}>Otevřít v tomto zařízení</a></p>
        <p className="text-sm break-all text-dim">Ruční zadání: <span data-testid="secret">{setup.secret}</span></p>
        <CodeInput value={code} onChange={setCode} />
        <ErrorBox text={finish.error} />
        <button className="btn-brand w-full" disabled={finish.busy}>Zapnout kódy</button>
      </form>
    );
  }
  const busy = key.busy || begin.busy;
  return (
    <div className="space-y-3">
      <Choice icon={<KeyRound />} name="Přístupový klíč" note="Otisk, obličej nebo PIN zařízení. Nejbezpečnější, heslo pak nepotřebujete." disabled={busy} onClick={() => key.submit()} />
      <Choice icon={<Smartphone />} name="Kód z aplikace" note="Šest číslic z ověřovací aplikace, zadává se po hesle." disabled={busy} onClick={() => begin.submit()} />
      <ErrorBox text={key.error || begin.error} />
    </div>
  );
}

const Choice = ({ icon, name, note, disabled, onClick }: { icon: ReactNode; name: string; note: string; disabled: boolean; onClick: () => void }) => (
  <button type="button" className="flex w-full items-center gap-4 rounded-2xl border border-line p-4 text-left transition hover:border-slate-400 hover:bg-fog disabled:opacity-50" disabled={disabled} onClick={onClick}>
    <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-fog text-ink">{icon}</span>
    <span><strong className="block text-lg">{name}</strong><span className="text-sm text-dim">{note}</span></span>
  </button>
);

/** Správa vlastního druhého ověření. Každou změnu potvrzuje heslo. */
export function Security({ api }: { api: Api }) {
  const [factors, setFactors] = useState<Factors | null>(null);
  const [password, setPassword] = useState('');
  const [adding, setAdding] = useState(false);
  const load = useSubmit(async () => setFactors(await api<Factors>('security')));
  // eslint-disable-next-line
  useEffect(() => void load.submit(), []);
  const remove = useSubmit(async (passkey: string | null) => {
    await api('security/remove', { password, passkey });
    await load.submit();
  });
  const date = (at: string) => new Date(at).toLocaleDateString('cs-CZ');
  const row = (id: string | null, icon: ReactNode, name: string, note: string) => (
    <li key={id ?? 'totp'} className="flex items-center gap-3 py-2">
      {icon}
      <span className="flex-1"><strong>{name}</strong><span className="block text-sm text-dim">{note}</span></span>
      <button className="btn px-3 text-red-800 hover:bg-fog" disabled={!password || remove.busy} aria-label={`Odebrat: ${name}`} onClick={() => remove.submit(id)}><Trash2 size={20} /></button>
    </li>
  );
  return (
    <section className="space-y-3">
      <h3 className="text-lg font-bold">Přihlašování</h3>
      {factors && (
        <ul className="divide-y divide-line">
          {factors.passkeys.map((p) => row(p.id, <KeyRound size={20} />, `Přístupový klíč ${p.name}`, `přidán ${date(p.created_at)}${p.last_used_at ? `, použit ${date(p.last_used_at)}` : ''}`))}
          {factors.totp && row(null, <Smartphone size={20} />, 'Kódy z aplikace', 'zadávají se po hesle')}
          {!factors.totp && !factors.passkeys.length && <li className="py-2 text-dim">Účet chrání jen heslo.</li>}
        </ul>
      )}
      <ErrorBox text={load.error || remove.error} />
      <Label text="Změnu potvrďte svým heslem">
        <input className="field" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Label>
      {adding ? (
        <AddFactor api={api} password={password} onAdded={() => { setAdding(false); return load.submit(); }} />
      ) : (
        <button className="btn-plain w-full" disabled={!password} onClick={() => setAdding(true)}>Přidat klíč nebo kódy</button>
      )}
    </section>
  );
}
