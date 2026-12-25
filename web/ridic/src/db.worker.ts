/** SQLite v souborovém systému prohlížeče (OPFS). Přežije restart i vybití, na rozdíl od paměti stránky. */
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';

export type Statement = [sql: string, bind?: (string | number | null)[]];

const ready = (async () => {
  const sqlite3 = await sqlite3InitModule();
  const pool = await sqlite3.installOpfsSAHPoolVfs({ name: 'msanita' });
  const db = new pool.OpfsSAHPoolDb('/msanita.db');
  db.exec(`
    create table if not exists kv (key text primary key, value text not null);
    -- state: 0 čeká na odeslání, 1 odesláno, 2 server odmítl
    create table if not exists events (id text primary key, body text not null, state int not null default 0, error text);
    create table if not exists positions (shift_id text, at text, lat real, lon real, speed real, accuracy real, sent int not null default 0, primary key (shift_id, at));
  `);
  return db;
})();

self.onmessage = async ({ data: { id, statements } }: MessageEvent<{ id: number; statements: Statement[] }>) => {
  try {
    const db = await ready;
    // Vše v jedné transakci, vrací se řádky posledního příkazu.
    const rows = db.transaction(() =>
      statements.map(([sql, bind]) => db.exec({ sql, bind, rowMode: 'object', returnValue: 'resultRows' })).at(-1),
    );
    self.postMessage({ id, rows });
  } catch (e) {
    self.postMessage({ id, error: String(e) });
  }
};
