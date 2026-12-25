import type { Statement } from './db.worker.ts';

const waiting = new Map<number, { resolve: (rows: never) => void; reject: (e: Error) => void }>();
let worker: Worker | undefined;
let counter = 0;

/** SQLite smí otevřít jen jedno okno. Druhé počká, až se první zavře. */
export function openDb(onBlocked: () => void) {
  if (!navigator.locks || !navigator.storage?.getDirectory) {
    return Promise.reject(new Error('Prohlížeč neumí bezpečně ukládat data. Otevřete aplikaci přes HTTPS v aktuálním prohlížeči a mimo anonymní režim.'));
  }
  return new Promise<void>((resolve, reject) => {
    const start = async () => {
      worker = new Worker(new URL('./db.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const w = waiting.get(data.id);
        waiting.delete(data.id);
        if (data.error) w?.reject(new Error(data.error));
        else w?.resolve(data.rows as never);
      };
      worker.onerror = (e) => reject(new Error(e.message));
      await sql('select 1').then(() => resolve(), reject);
      return new Promise<void>(() => {}); // zámek držíme do zavření okna
    };
    navigator.locks.request('msanita-db', { ifAvailable: true }, (lock) => {
      if (lock) return start();
      onBlocked();
      navigator.locks.request('msanita-db', start);
    });
  });
}

export const batch = <T = unknown>(statements: Statement[]) =>
  new Promise<T[]>((resolve, reject) => {
    const id = ++counter;
    waiting.set(id, { resolve, reject });
    worker!.postMessage({ id, statements });
  });

export const sql = <T = unknown>(query: string, ...bind: (string | number | null)[]) => batch<T>([[query, bind.length ? bind : undefined]]);

export const setKv = (key: string, value: unknown): Statement => ['insert or replace into kv values (?, ?)', [key, JSON.stringify(value)]];
export const getKv = async <T>(key: string): Promise<T | null> => {
  const [row] = await sql<{ value: string }>('select value from kv where key = ?', key);
  return row ? JSON.parse(row.value) : null;
};
