import { expect, test } from '@playwright/test';
import { driver, Server, shot } from './setup.ts';

const server = new Server(8803);
test.beforeAll(async () => {
  server.addMap('20261220');
  await server.start();
});
test.afterAll(() => server.dispose());

test('stažení mapy, nabídka novější verze a mapa bez signálu', async ({ browser }) => {
  const tablet = await driver(browser, server);
  const files = () =>
    tablet.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('maps', { create: true });
      const names: string[] = [];
      for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
      return names;
    });

  await expect(tablet.getByText('Mapa pro jízdu bez signálu (verze 20. 12. 2026)')).toBeVisible();
  await tablet.getByRole('button', { name: /Stáhnout/ }).click();
  await expect(tablet.getByText('Mapa pro jízdu bez signálu')).toBeHidden();
  await expect.poll(files, { timeout: 40_000 }).toEqual(['20261220.pmtiles']);
  await expect(tablet.getByText(/Stahuji mapu/)).toBeHidden({ timeout: 40_000 });

  // Na server přibude novější podklad, aplikace ho po připojení nabídne.
  server.addMap('20261224');
  await tablet.reload();
  await expect(tablet.getByText('Nové mapové podklady (verze 24. 12. 2026)')).toBeVisible();
  await shot(tablet, 'ridic-nova-mapa');

  // Výpadek uprostřed stahování: stará mapa zůstává, stahování naváže.
  let parts = 0;
  await tablet.context().route('**/map/20261224.pmtiles', (route) => (++parts === 4 ? route.abort() : route.continue()));
  await tablet.getByRole('button', { name: /Stáhnout/ }).click();
  await expect(tablet.getByText('Stahování přerušeno')).toBeVisible({ timeout: 40_000 });
  expect(await files()).toContain('20261220.pmtiles');
  const before = parts;
  await tablet.getByRole('button', { name: /Stáhnout/ }).click();
  await expect.poll(files, { timeout: 40_000 }).toEqual(['20261224.pmtiles']);
  expect(parts - before).toBe(Math.ceil(126880244 / (4 * 1024 * 1024)) - 3);

  // Bez serveru i sítě se mapa vykreslí ze zařízení.
  await tablet.evaluate(() => navigator.serviceWorker.ready);
  await server.stop();
  const failed: string[] = [];
  tablet.on('requestfailed', (r) => failed.push(new URL(r.url()).pathname));
  await tablet.reload();
  await expect(tablet.getByTestId('connection')).toContainText('Bez spojení');
  await tablet.waitForTimeout(3000);
  await shot(tablet, 'ridic-mapa-offline');
  expect(failed.filter((p) => !p.startsWith('/api/'))).toEqual([]);
  const png = await tablet.getByRole('region', { name: 'Mapa' }).screenshot();
  expect(png.length).toBeGreaterThan(60_000); // prázdná plocha má jen pár kB
  await server.start();
});
