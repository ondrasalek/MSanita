import { expect, test } from '@playwright/test';
import { dispatcher, driver, reading, Server, shot, startShift } from './setup.ts';

const server = new Server(8801);
test.beforeAll(async () => {
  server.addMap('20261224');
  await server.start();
});
test.afterAll(() => server.dispose());

test('celá směna podle Tabulky 1, uprostřed bez serveru', async ({ browser }) => {
  const [desk, tablet] = await Promise.all([dispatcher(browser, server), driver(browser, server)]);
  const button = (name: string) => tablet.getByRole('button', { name, exact: true });

  // Dispečer zadá nový převoz, řidič ho dostane bez obnovení stránky.
  await desk.getByRole('button', { name: 'Nový převoz' }).click();
  await desk.getByLabel('Čas vyzvednutí').fill('15:00');
  await desk.getByLabel('Čas příjezdu do cíle').fill('15:45');
  await desk.getByLabel('Odkud').fill('Lukov DS');
  await desk.getByLabel('Kam', { exact: true }).fill('KNTB Zlín');
  await desk.getByLabel('Pacient').fill('p. Testovací');
  await desk.getByLabel('Kód pojišťovny').fill('205');
  await desk.getByRole('dialog').getByRole('combobox', { name: 'Řidič' }).selectOption('Jan Novotný');
  await shot(desk, 'dispecink-formular');
  await desk.getByRole('button', { name: 'Vytvořit převoz' }).click();
  await expect(tablet.getByTestId('unread')).toHaveText('1');
  await tablet.getByRole('button', { name: /Oznámení/ }).click();
  await expect(tablet.getByText('15:00 Lukov DS → KNTB Zlín')).toBeVisible();
  await shot(tablet, 'ridic-oznameni');
  await tablet.getByRole('button', { name: 'Zavřít' }).click();
  await expect(tablet.getByTestId('unread')).toBeHidden();

  await startShift(tablet, '355637');
  await expect(desk.getByTestId('live')).toContainText('Jan Novotný');
  await expect(desk.getByTestId('live')).toContainText('Poloha teď', { timeout: 20_000 });

  await button('Vyrazit k pacientovi').click();
  await expect(desk.getByTestId('live')).toContainText('Jede k pacientovi: p. Macek');
  await button('Jsem na místě').click();
  await reading(tablet, '355647', 'Potvrdit příjezd k pacientovi');
  await button('Výjezd').click();
  await reading(tablet, '355647', 'Zapsat výjezd');
  await expect(tablet.getByTestId('onboard')).toHaveText('2'); // pacient + doprovod
  await expect(desk.getByTestId('live')).toContainText('Veze: p. Macek');
  await tablet.waitForTimeout(1500); // dokreslení mapy pro snímek
  await shot(tablet, 'ridic-jizda');
  await shot(desk, 'dispecink-mapa');

  // Server vypadne, řidič navíc restartuje aplikaci.
  await tablet.evaluate(() => navigator.serviceWorker.ready);
  await server.stop();
  await tablet.reload();
  await expect(tablet.getByTestId('connection')).toContainText('Bez spojení');
  await expect(tablet.getByTestId('onboard')).toHaveText('2');
  await button('Příjezd').click();
  await reading(tablet, '355657', 'Zapsat příjezd');
  await expect(tablet.getByTestId('connection')).toContainText('Čeká na odeslání: 1');
  await button('Vyrazit k pacientovi').click();
  await button('Jsem na místě').click();
  await reading(tablet, '355658', 'Potvrdit příjezd k pacientovi');
  await button('Výjezd').click();
  await reading(tablet, '355658', 'Zapsat výjezd');
  await button('Příjezd').click();
  await reading(tablet, '355733', 'Zapsat příjezd');
  await button('Jízda bez pacienta / na základnu').click();
  await tablet.getByRole('dialog').getByLabel('Cíl').fill('KNTB Zlín');
  await button('Vyrazit').click();
  await button('Příjezd na místo').click();
  await reading(tablet, '355807', 'Zapsat příjezd');
  await expect(tablet.getByTestId('connection')).toContainText('Čeká na odeslání: 7');
  await tablet.reload();
  await expect(tablet.getByTestId('connection')).toContainText('Čeká na odeslání: 7');

  await server.start();
  await expect(tablet.getByTestId('connection')).toHaveText('Spojeno s dispečinkem', { timeout: 25_000 });

  await tablet.getByRole('button', { name: 'Kniha jízd' }).click();
  await button('Odstavit vozidlo').click();
  await reading(tablet, '355807', 'Uzavřít knihu jízd');
  await expect(tablet.getByTestId('leg')).toHaveCount(5);
  await expect(tablet.getByTestId('logbook-sum')).toContainText('Plné85 km');
  await expect(tablet.getByTestId('logbook-sum')).toContainText('Prázdné85 km');
  await expect(tablet.getByTestId('logbook-sum')).toContainText('3, z toho pacientů 2');
  await shot(tablet, 'ridic-kniha');

  // Dispečink má totéž a každou událost jen jednou.
  await desk.getByRole('button', { name: 'Kniha jízd' }).click();
  await expect(desk.getByTestId('leg')).toHaveCount(5, { timeout: 15_000 });
  await expect(desk.getByTestId('logbook-sum')).toContainText('Plné85 km');
  await expect(desk.getByTestId('logbook-sum')).toContainText('Prázdné85 km');
  await shot(desk, 'dispecink-kniha');
  expect(server.sql('select count(*) from events')).toBe('12');
  await desk.getByRole('button', { name: 'Převozy', exact: true }).click();
  await expect(desk.locator('[data-status=done]')).toHaveCount(2);
  await shot(desk, 'dispecink-prevozy');
});
