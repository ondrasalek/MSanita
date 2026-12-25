import { randomUUID } from 'node:crypto';
import { devices, expect, test } from '@playwright/test';
import { dispatcher, driver, reading, Server, shot, signIn, startShift } from './setup.ts';

const server = new Server(8802);
test.beforeAll(() => server.start());
test.afterAll(() => server.dispose());
test.describe.configure({ mode: 'serial' });

test('navigace nabídne aplikace, volbu si pamatuje a jde změnit', async ({ browser }) => {
  const { defaultBrowserType, ...iphone } = devices['iPhone 14'];
  const context = await browser.newContext(iphone);
  const opened: string[] = [];
  await context.route(/mapy\.com|waze\.com/, (route) => {
    opened.push(route.request().url());
    return route.fulfill({ body: 'ok' });
  });
  const page = await context.newPage();
  await signIn(page, `${server.url}/ridic/`, 'petr');
  await page.getByRole('button', { name: 'Navigovat' }).click();
  await expect(page.getByRole('link', { name: 'Výchozí v telefonu' })).toHaveAttribute('href', /^geo-navigation:\/\/\/directions\?destination=49\.\d+,17\.\d+$/);
  await expect(page.getByRole('link', { name: 'Apple Mapy' })).toBeVisible();
  const [mapy] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Mapy.com' }).click()]);
  await mapy.close();
  await expect.poll(() => opened[0]).toMatch(/end=17\.\d+,49\.\d+&/); // délka před šířkou
  await page.reload();
  await expect(page.getByRole('link', { name: 'Navigovat' })).toHaveAttribute('href', /mapy\.com/);
  await page.getByRole('button', { name: /Změnit navigaci/ }).click();
  await page.waitForTimeout(300);
  await shot(page, 'ridic-navigace');
  await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Waze' }).click()]);
  await expect(page.getByRole('link', { name: 'Navigovat' })).toHaveAttribute('href', /waze\.com\/ul\?ll=49\.\d+,17\.\d+&navigate=yes/);
  await shot(page, 'ridic-navigace-zvolena');
  await context.close();
});

test('zrušený převoz, který offline řidič odvezl, se neztratí a dispečer to ví', async ({ browser }) => {
  const [desk, tablet] = await Promise.all([dispatcher(browser, server), driver(browser, server)]);
  await startShift(tablet, '1000');
  await expect(desk.getByTestId('live')).toHaveCount(1);
  await tablet.context().setOffline(true);

  await tablet.getByRole('button', { name: 'Výjezd', exact: true }).click();
  await reading(tablet, '1010', 'Zapsat výjezd');

  await desk.getByRole('button', { name: 'Převozy', exact: true }).click();
  await desk.getByTestId('row').filter({ hasText: 'p. Macek' }).getByRole('button', { name: 'Upravit' }).click();
  await desk.getByRole('button', { name: 'Zrušit převoz' }).click();
  await desk.getByRole('button', { name: 'Opravdu zrušit převoz?' }).click();
  await expect(desk.locator('[data-status=cancelled]')).toHaveCount(1);

  await tablet.context().setOffline(false);
  await expect(tablet.getByText('Dispečink tento převoz mezitím zrušil')).toBeVisible({ timeout: 20_000 });
  await expect(desk.getByText('odvezen přes zrušení')).toBeVisible();
  await desk.getByRole('button', { name: /Oznámení/ }).click();
  await expect(desk.getByText('Pozor: odvezen zrušený převoz')).toBeVisible();
});

test('vrácení kroku, neuskutečněný převoz a uzavření směny dispečinkem', async ({ browser }) => {
  const [desk, tablet] = await Promise.all([dispatcher(browser, server), driver(browser, server, 'petr')]);
  await startShift(tablet, '5000', '4A2 3000 Mercedes Sprinter');
  await tablet.getByRole('button', { name: 'Výjezd', exact: true }).click();
  const dialog = tablet.getByRole('dialog');
  await dialog.getByLabel('Stav tachometru').fill('4999');
  await expect(dialog.getByRole('button', { name: 'Zapsat výjezd' })).toBeDisabled();
  await reading(tablet, '5900', 'Zapsat výjezd');
  await expect(tablet.getByTestId('onboard')).toHaveText('1');

  await tablet.getByRole('button', { name: /Vrátit krok/ }).click();
  await tablet.getByRole('dialog').getByRole('button', { name: 'Vrátit krok' }).click();
  await expect(tablet.getByTestId('onboard')).toHaveText('0');
  await expect(tablet.getByText('5 000 km').or(tablet.getByText('5000 km')).first()).toBeVisible();

  await tablet.getByRole('button', { name: 'Pacient nejede' }).click();
  await tablet.getByLabel('Důvod').fill('Není doma');
  await tablet.getByRole('button', { name: 'Nahlásit dispečinku' }).click();
  await desk.getByRole('button', { name: 'Převozy', exact: true }).click();
  await expect(desk.locator('[data-status=failed]')).toContainText('Není doma');

  await desk.getByRole('button', { name: 'Přehled' }).click();
  await desk.getByRole('button', { name: 'Tabulka' }).click();
  await shot(desk, 'dispecink-tabulka');
  await desk.getByTestId('live-row').filter({ hasText: 'Petr Svoboda' }).getByRole('button', { name: 'Uzavřít směnu' }).click();
  await desk.getByRole('dialog').getByRole('button', { name: 'Uzavřít směnu' }).click();
  await expect(tablet.getByRole('heading', { name: 'Začít směnu' })).toBeVisible();
});

test('druhé okno počká, vypršené přihlášení nic neztratí, odhlášení smaže pacienty', async ({ browser }) => {
  const tablet = await driver(browser, server, 'petr');
  const second = await tablet.context().newPage();
  await second.goto(`${server.url}/ridic/`);
  await expect(second.getByText('už běží v jiném okně')).toBeVisible();
  await second.close();

  await startShift(tablet, '6000', '7Z5 1180 Ford Transit');
  await expect(tablet.getByTestId('connection')).toHaveText('Spojeno s dispečinkem');
  server.sql('delete from sessions');
  await tablet.getByRole('button', { name: 'Kniha jízd' }).click();
  await tablet.getByRole('button', { name: 'Odstavit vozidlo' }).click();
  await reading(tablet, '6001', 'Uzavřít knihu jízd');
  await expect(tablet.getByText('Přihlášení vypršelo.')).toBeVisible();
  await expect(tablet.getByTestId('connection')).toContainText('Čeká na odeslání: 1');

  // Kolega se nesmí přihlásit přes cizí neodeslané záznamy.
  await tablet.getByRole('button', { name: 'Přihlásit' }).click();
  const dialog = tablet.getByRole('dialog');
  await dialog.getByLabel('Přihlašovací jméno').fill('jan');
  await dialog.getByLabel('Heslo').fill('demo1234');
  await dialog.getByRole('button', { name: 'Přihlásit' }).click();
  await expect(dialog.getByRole('alert')).toContainText('neodeslané záznamy');
  await dialog.getByLabel('Přihlašovací jméno').fill('petr');
  await dialog.getByRole('button', { name: 'Přihlásit' }).click();
  await expect(tablet.getByTestId('connection')).toHaveText('Spojeno s dispečinkem');
  expect(server.sql("select count(*) from shifts s join users u on u.id = s.driver_id where u.login = 'petr' and ended_at is null")).toBe('0');

  await tablet.getByRole('button', { name: /Petr Svoboda/ }).click();
  await tablet.getByRole('button', { name: 'Odhlásit' }).click();
  await expect(tablet.getByLabel('Heslo')).toBeVisible();
  await tablet.context().setOffline(true);
  await tablet.reload();
  await expect(tablet.getByLabel('Heslo')).toBeVisible();
});

test('poloha povolená až dodatečně naskočí sama, nepřesná se ohlásí', async ({ browser }) => {
  const page = await driver(browser, server, 'petr');
  const context = page.context();
  await context.clearPermissions();
  await page.reload();
  await expect(page.getByText('Telefon polohu nepovolil.')).toBeVisible();
  await context.grantPermissions(['geolocation']);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByLabel('Moje poloha')).toBeAttached();
  await expect(page.getByText('Telefon polohu nepovolil.')).toBeHidden();
  await context.setGeolocation({ latitude: 49.2, longitude: 17.6, accuracy: 4000 });
  await page.reload();
  await expect(page.getByText('Poloha je příliš nepřesná.')).toBeVisible();
  await context.close();
});

test('pravidla na serveru', async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: server.url });
  const post = (url: string, data: unknown) => api.post(url, { data });
  expect((await api.get('/api/dispecink/overview')).status()).toBe(401);
  expect((await post('/api/dispecink/login', { login: 'jan', password: 'demo1234' })).status()).toBe(403);
  expect((await post('/api/ridic/login', { login: 'jan', password: 'špatně' })).status()).toBe(401);
  await post('/api/ridic/login', { login: 'jan', password: 'demo1234' });
  for (const path of ['overview', 'day?day=2026-01-01']) expect((await api.get(`/api/dispecink/${path}`)).status()).toBe(401);

  // Cizí převoz vidí bez telefonu a pojišťovny.
  const snapshot = await (await api.get('/api/ridic/snapshot')).json();
  const other = snapshot.transports.find((t: { mine: boolean }) => !t.mine);
  expect([other.patient, other.phone, other.insurer]).toEqual(['', '', '']);
  expect(snapshot.transports.find((t: { patient: string }) => t.patient === 'p. Novák').phone).not.toBe('');

  // Opakované odeslání nic nezdvojí, vadný záznam nezablokuje ostatní, cizí směna je zakázaná.
  const shift = randomUUID();
  const at = new Date().toISOString();
  const event = (more: object) => ({ id: randomUUID(), shift_id: shift, at, odometer: 1, place: 'X', ...more });
  const foreign = server.sql("select s.id from shifts s join users u on u.id = s.driver_id where u.login = 'petr' limit 1");
  const events = [
    event({ kind: 'shift_start', vehicle_id: snapshot.vehicles[0].id }),
    event({ kind: 'depart', transport_id: other.id }),
    event({ kind: 'free_arrive', shift_id: foreign }),
    event({ kind: 'nesmysl' }),
    event({ kind: 'shift_end' }),
  ];
  const body = { events, positions: [{ shift_id: shift, at, lat: 49, lon: 17, speed: null, accuracy: 5 }] };
  for (let i = 0; i < 2; i++) {
    const { rejected } = await (await post('/api/ridic/sync', body)).json();
    expect(rejected.map((r: { id: string }) => r.id)).toEqual(events.slice(1, 4).map((e) => e.id));
  }
  expect(server.sql(`select count(*) from events where shift_id = '${shift}'`)).toBe('2');
  expect(server.sql(`select count(*) from positions where shift_id = '${shift}'`)).toBe('1');

  // Dva dispečeři nad jedním převozem: druhý musí data načíst znovu.
  await post('/api/dispecink/login', { login: 'dispecer', password: 'demo1234' });
  const day = server.sql('select max(day) from transports');
  const { transports } = await (await api.get(`/api/dispecink/day?day=${day}`)).json();
  const t = transports.find((x: { patient: string }) => x.patient === 'pí Dvořáková');
  const save = () => api.put(`/api/dispecink/transports/${t.id}/${t.version}`, { data: { ...t, note: 'změna' } });
  expect((await save()).status()).toBe(204);
  expect((await save()).status()).toBe(409);
  expect((await post('/api/dispecink/transports', [{ ...t, patient: '' }])).status()).toBe(400);
});

test('cizí pacienti nejsou v zařízení řidiče a staré údaje se samy smažou', async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: server.url });
  await api.post('/api/ridic/login', { data: { login: 'jan', password: 'demo1234' } });
  const response = await api.get('/api/ridic/snapshot');
  expect(response.headers()['strict-transport-security']).toBeTruthy();
  const { transports } = await response.json();
  const foreign = transports.filter((t: { mine: boolean }) => !t.mine);
  expect(foreign.length).toBeGreaterThan(0);
  for (const t of foreign) expect([t.patient, t.phone, t.insurer, t.note, t.mobility]).toEqual(['', '', '', '', null]);

  const [recent, old] = server.sql('select id from transports order by pickup, id limit 2').split('\n');
  server.sql(`update transports set patient = 'p. Starý', from_name = 'Soukromá 1', to_name = 'KNTB Zlín', escorts = 1, day = current_date - 100 where id = '${old}'`);
  const before = server.sql(`select patient from transports where id = '${recent}'`);
  await server.stop();
  await server.start({ KEEP_PATIENTS_DAYS: '90' });
  await expect(() =>
    expect(server.sql(`select patient, phone, from_name, from_lat is null, to_name, escorts from transports where id = '${old}'`)).toBe('Odstraněno||Adresa odstraněna|t|KNTB Zlín|1'),
  ).toPass({ timeout: 5000 });
  expect(server.sql(`select patient from transports where id = '${recent}'`)).toBe(before);
});
