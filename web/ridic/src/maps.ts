import { openLocalMap } from '../../shared/map.tsx';
import type { MapInfo } from '../../shared/types.ts';
import { batch, getKv, setKv } from './db.ts';

const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('maps', { create: true });
const fileName = (version: string) => `${version}.pmtiles`;

/** Mapa uložená v zařízení, nebo null. Poškozený soubor se bere, jako by nebyl. */
export async function storedMap() {
  const version = await getKv<string>('map');
  if (!version) return null;
  try {
    const file = await (await (await folder()).getFileHandle(fileName(version))).getFile();
    return { version, source: await openLocalMap(file) };
  } catch (e) {
    console.error('Uloženou mapu nejde otevřít', e);
    return null;
  }
}

/** Stáhne novou mapu, ověří ji a teprve potom přepne. Do té doby platí stará. */
export async function downloadMap(info: MapInfo, onProgress: (part: number) => void) {
  const name = fileName(info.version);
  const worker = new Worker(new URL('./map.worker.ts', import.meta.url), { type: 'module' });
  try {
    await new Promise<void>((resolve, reject) => {
      worker.onmessage = ({ data }) => {
        if (data.error) reject(new Error(data.error));
        else onProgress(data.progress);
        if (data.finished) resolve();
      };
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage({ url: info.url, name, size: info.size });
    });
  } finally {
    worker.terminate();
  }
  const dir = await folder();
  let source: string;
  try {
    source = await openLocalMap(await (await dir.getFileHandle(name)).getFile());
  } catch {
    await dir.removeEntry(name);
    throw new Error('Stažená mapa je poškozená, zkuste to znovu.');
  }
  await batch([setKv('map', info.version)]);
  return { version: info.version, source };
}

/** Uklidí staré mapy. Volá se až po přepnutí zobrazení na novou. */
export async function removeOtherMaps(version: string) {
  const dir = await folder();
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
    if (name !== fileName(version)) await dir.removeEntry(name).catch(() => {});
  }
}
