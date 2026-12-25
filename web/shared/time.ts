const ZONE = 'Europe/Prague';
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE });
const clock = new Intl.DateTimeFormat('cs-CZ', { timeZone: ZONE, hour: '2-digit', minute: '2-digit' });

/** RRRR-MM-DD v českém čase. (toISOString() je v UTC a po půlnoci vrací včerejšek.) */
export const pragueDay = (at: Date | string = new Date()) => day.format(new Date(at));

export const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export const hm = (at: string | Date) => clock.format(new Date(at));

const FIVE = 5 * 60_000;
/** V knize jízd se čas zaokrouhluje nahoru na 5 minut, uložený zůstává přesný. */
export const hm5 = (at: string) => hm(new Date(Math.ceil(Date.parse(at) / FIVE) * FIVE));

export const czDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric' });

export const ago = (at: string, now = Date.now()) => {
  const min = Math.floor((now - Date.parse(at)) / 60_000);
  return min < 1 ? 'teď' : min < 60 ? `před ${min} min` : `před ${Math.floor(min / 60)} h`;
};
