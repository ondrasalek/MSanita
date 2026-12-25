import { useEffect } from 'react';
import { sql } from './db.ts';
import { addPosition, set, type Position } from './store.ts';

const rad = Math.PI / 180;
const meters = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(h));
};

/** Odhad ujetých km od posledního záznamu tachometru. Jen předvyplní pole, platí to, co potvrdí řidič. */
export async function kmSince(shiftId: string, at: string) {
  const rows = await sql<Position>('select * from positions where shift_id = ? and at >= ? order by at', shiftId, at);
  let sum = 0;
  for (let i = 1; i < rows.length; i++) sum += meters(rows[i - 1], rows[i]);
  return Math.round(sum / 1000);
}

/**
 * O polohu žádá hned po otevření aplikace. Mimo směnu ji jen ukáže na mapě v zařízení,
 * ukládá a posílá se výhradně během směny. Zvýšení `attempt` požádá znovu.
 */
export function useTracking(shiftId: string | undefined, attempt: number) {
  useEffect(() => {
    if (!navigator.geolocation) return set({ gps: 'denied' });
    let last: Position | null = null;
    let watch = 0;
    let denied = false;
    const start = () => {
      navigator.geolocation.clearWatch(watch);
      denied = false;
      set({ gps: 'waiting' });
      watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        // Ne `timestamp` z prohlížeče: iOS ho umí vrátit o 31 let zpátky (počítá od roku 2001). Díky maximumAge 0 je poloha vždy čerstvá.
        const now = Date.now();
        if (coords.accuracy > 100) {
          // Vypnutá „Přesná poloha“ v telefonu dává odchylku v kilometrech, na trasu ani mapu se nehodí.
          if (!last) set({ gps: coords.accuracy > 1000 ? 'coarse' : 'waiting' });
          return;
        }
        const p: Position = { shift_id: shiftId ?? '', at: new Date(now).toISOString(), lat: coords.latitude, lon: coords.longitude, speed: coords.speed, accuracy: coords.accuracy };
        const seconds = last ? (now - Date.parse(last.at)) / 1000 : Infinity;
        // Stojící auto: GPS poskakuje, proto drobné posuny nezapisujeme a jednou za minutu jen potvrdíme polohu.
        const moved = last ? meters(last, p) > Math.max(20, coords.accuracy) : true;
        if (seconds < 5 || (!moved && seconds < 60)) return;
        const stored = moved || !last ? p : { ...p, lat: last.lat, lon: last.lon };
        last = stored;
        if (shiftId) void addPosition(stored);
        else set({ position: stored, gps: 'ok' });
      },
      (e) => {
        denied = e.code === e.PERMISSION_DENIED;
        set({ gps: denied ? 'denied' : 'waiting' });
      },
      { enableHighAccuracy: true, maximumAge: 0 },
    );
    };
    start();
    // Po odmítnutí sledování končí. Řidič se vrací z nastavení telefonu, zkusit to znovu.
    const retry = () => {
      if (denied && document.visibilityState === 'visible') start();
    };
    document.addEventListener('visibilitychange', retry);
    const stop = () => {
      navigator.geolocation.clearWatch(watch);
      document.removeEventListener('visibilitychange', retry);
    };
    if (!shiftId) return stop;
    let lock: WakeLockSentinel | undefined;
    const awake = () => {
      if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').then((l) => (lock = l), () => {});
    };
    awake();
    document.addEventListener('visibilitychange', awake);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', awake);
      void lock?.release();
    };
  }, [shiftId, attempt]);
}
