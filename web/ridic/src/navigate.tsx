import { ChevronDown, Navigation } from 'lucide-react';
import { useState } from 'react';
import { Modal } from '../../shared/ui.tsx';

// iPad se hlásí jako Mac, pozná se podle dotykové obrazovky.
export const IOS = /iPhone|iPad/.test(navigator.userAgent) || (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1);
const ANDROID = /Android/.test(navigator.userAgent);

// Předávají se jen souřadnice, nikdy jméno pacienta. Mapy.com chtějí nejdřív délku, pak šířku.
const APPS: Record<string, { name: string; url: (lat: number, lon: number) => string }> = {
  ...(IOS && { system: { name: 'Výchozí v telefonu', url: (lat, lon) => `geo-navigation:///directions?destination=${lat},${lon}` } }),
  ...(ANDROID && { system: { name: 'Výchozí v telefonu', url: (lat, lon) => `geo:${lat},${lon}?q=${lat},${lon}` } }),
  mapy: { name: 'Mapy.com', url: (lat, lon) => `https://mapy.com/fnc/v1/route?mapset=traffic&end=${lon},${lat}&routeType=car_fast_traffic&navigate=true` },
  waze: { name: 'Waze', url: (lat, lon) => `https://waze.com/ul?ll=${lat},${lon}&navigate=yes` },
  google: { name: 'Google Mapy', url: (lat, lon) => `https://www.google.com/maps/dir/?api=1&travelmode=driving&dir_action=navigate&destination=${lat},${lon}` },
  ...(!ANDROID && { apple: { name: 'Apple Mapy', url: (lat, lon) => `https://maps.apple.com/directions?destination=${lat},${lon}&mode=driving` } }),
};

/** Otevře navigaci v aplikaci, kterou si řidič zvolil. Web nezjistí, co je v telefonu nainstalované, proto se ptá. */
export function Navigate({ lat, lon }: { lat: number; lon: number }) {
  const [choosing, setChoosing] = useState(false);
  const [saved, setSaved] = useState(() => localStorage.getItem('navigation') ?? '');
  const app = APPS[saved];
  const link = (id: string) => {
    const href = APPS[id].url(lat, lon);
    // Odkaz do systému se otevírá na místě, v novém panelu by po něm zůstala prázdná stránka.
    return href.startsWith('https') ? { href, target: '_blank', rel: 'noreferrer' } : { href };
  };
  const face = <><Navigation size={18} /> Navigovat</>;
  return (
    <>
      {app ? (
        <span className="flex flex-1 rounded-2xl border border-line">
          <a className="btn min-w-0 flex-1 px-2 hover:bg-fog" title={`Otevře: ${app.name}`} {...link(saved)}>{face}</a>
          <button className="btn w-12 shrink-0 border-l border-line px-0 hover:bg-fog" aria-label={`Změnit navigaci, teď ${app.name}`} onClick={() => setChoosing(true)}><ChevronDown size={20} /></button>
        </span>
      ) : (
        <button className="btn flex-1 border border-line px-3 hover:bg-fog" onClick={() => setChoosing(true)}>{face}</button>
      )}
      {choosing && (
        <Modal title="Čím navigovat?" onClose={() => setChoosing(false)}>
          <div className="space-y-2">
            {Object.keys(APPS).map((id) => (
              <a
                key={id}
                className={`btn w-full justify-between border text-lg hover:bg-fog ${id === saved ? 'border-ink' : 'border-line'}`}
                {...link(id)}
                onClick={() => {
                  localStorage.setItem('navigation', id);
                  setSaved(id);
                  setChoosing(false);
                }}
              >
                {APPS[id].name}
                {id === saved && <span className="text-sm text-dim">naposledy</span>}
              </a>
            ))}
            <p className="pt-2 text-sm text-dim">Volba se zapamatuje, změníte ji šipkou vedle tlačítka Navigovat. Během navigace dispečink nevidí vaši aktuální polohu.</p>
          </div>
        </Modal>
      )}
    </>
  );
}
