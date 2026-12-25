/** Stahuje mapu po částech rovnou do souboru. Po výpadku signálu pokračuje tam, kde skončila. */
// Rozhraní dostupné jen ve workeru, v typech pro DOM chybí.
interface SyncFile {
  getSize(): number;
  truncate(size: number): void;
  write(data: Uint8Array, options: { at: number }): number;
  flush(): void;
  close(): void;
}

const PART = 4 * 1024 * 1024;

self.onmessage = async ({ data: { url, name, size } }: MessageEvent<{ url: string; name: string; size: number }>) => {
  let file: SyncFile | undefined;
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('maps', { create: true });
    const handle = await dir.getFileHandle(name, { create: true });
    file = await (handle as unknown as { createSyncAccessHandle(): Promise<SyncFile> }).createSyncAccessHandle();
    let done = file.getSize();
    if (done > size) {
      file.truncate(0);
      done = 0;
    }
    while (done < size) {
      self.postMessage({ progress: done / size });
      const response = await fetch(url, { headers: { Range: `bytes=${done}-${Math.min(done + PART, size) - 1}` }, signal: AbortSignal.timeout(120_000) });
      if (response.status !== 206) throw new Error(`Mapa není na serveru dostupná (${response.status}).`);
      const part = new Uint8Array(await response.arrayBuffer());
      if (part.length === 0) throw new Error('Server poslal prázdnou odpověď.');
      file.write(part, { at: done });
      file.flush();
      done += part.length;
    }
    file.close();
    self.postMessage({ progress: 1, finished: true });
  } catch (e) {
    file?.close();
    const quota = e instanceof DOMException && e.name === 'QuotaExceededError';
    const offline = e instanceof TypeError || (e instanceof DOMException && e.name === 'TimeoutError');
    self.postMessage({
      error: quota ? 'V zařízení není dost místa.' : offline ? 'Stahování přerušeno, pokračovat bude od stejného místa.' : (e as Error).message,
    });
  }
};
