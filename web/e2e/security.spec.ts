import { createHmac } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { Server, shot, signIn, startShift } from './setup.ts';

const server = new Server(8806);
test.beforeAll(() => server.start({ REQUIRE_2FA: '1' }));
test.afterAll(() => server.dispose());
test.describe.configure({ mode: 'serial' });

const code = (base32: string, step = Math.floor(Date.now() / 30_000)) => {
  const bits = [...base32].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', key).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};

/** Virtuální čtečka otisků v prohlížeči. */
async function authenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
}

let secret = '';
test('dispečer si nastaví kódy, každý platí jednou a heslo samo nestačí', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await signIn(page, `${server.url}/dispecink/`, 'dispecer');
  await expect(page.getByRole('heading', { name: 'Zabezpečte svůj účet' })).toBeVisible();
  await shot(page, 'zabezpeceni');
  // Nedokončené přihlášení neotevře data.
  expect((await page.request.get(`${server.url}/api/dispecink/overview`)).status()).toBe(401);
  await page.getByRole('button', { name: /Kód z aplikace/ }).click();
  // Obrázek musí projít i přes CSP.
  await expect.poll(() => page.getByAltText('Kód QR pro ověřovací aplikaci').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  secret = await page.getByTestId('secret').innerText();
  const used = code(secret);
  await page.getByLabel('Kód z aplikace').fill(used);
  await page.getByRole('button', { name: 'Zapnout kódy' }).click();
  await expect(page.getByRole('button', { name: 'Nový převoz' })).toBeVisible();

  await page.getByRole('button', { name: 'Odhlásit' }).click();
  await expect(page.getByLabel('Heslo')).toBeVisible();
  await signIn(page, `${server.url}/dispecink/`, 'dispecer');
  await page.getByLabel('Kód z aplikace').fill(used);
  await page.getByRole('button', { name: 'Potvrdit' }).click();
  await expect(page.getByRole('alert')).toContainText('už použitý');
  expect((await page.request.get(`${server.url}/api/dispecink/overview`)).status()).toBe(401);
  // Do nastavení se s polovičním přihlášením také nesmí, jinak by šel kód obejít.
  expect((await page.request.post(`${server.url}/api/dispecink/security/totp/start`, { data: {} })).status()).toBe(401);
  await page.getByLabel('Kód z aplikace').fill(code(secret, Math.floor(Date.now() / 30_000) + 1));
  await page.getByRole('button', { name: 'Potvrdit' }).click();
  await expect(page.getByRole('button', { name: 'Nový převoz' })).toBeVisible();
  await page.context().storageState({ path: `${server.maps}/desk.json` });
});

test('řidič s přístupovým klíčem, odhlášení na dálku a protokol', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, permissions: ['geolocation'], geolocation: { latitude: 49.2, longitude: 17.6, accuracy: 5 } });
  const tablet = await context.newPage();
  await authenticator(tablet);
  await signIn(tablet, `${server.url}/ridic/`, 'jan');
  await tablet.getByRole('button', { name: /Přístupový klíč/ }).click();
  await expect(tablet.getByTestId('connection')).toContainText('Spojeno');
  await startShift(tablet, '100');
  await expect(tablet.getByText('p. Macek').first()).toBeVisible();
  await expect(tablet.getByTestId('connection')).toHaveText('Spojeno s dispečinkem');

  const desk = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: `${server.maps}/desk.json` })).newPage();
  await desk.goto(`${server.url}/dispecink/`);
  await desk.getByRole('button', { name: 'Správa' }).click();
  await desk.getByRole('button', { name: /Jan Novotný/ }).click();
  await expect(desk.getByText('přístupové klíče: 1')).toBeVisible();
  await shot(desk, 'dispecink-zarizeni');
  // Záznam pořízený bez signálu nesmí odhlášením zmizet.
  await context.setOffline(true);
  await tablet.getByRole('button', { name: 'Vyrazit k pacientovi' }).click();
  await expect(tablet.getByTestId('connection')).toContainText('Čeká na odeslání: 1');
  await desk.getByRole('button', { name: 'Odhlásit všechna zařízení' }).click();
  await desk.getByRole('button', { name: 'Opravdu odhlásit?' }).click();
  await expect(desk.getByRole('dialog')).toBeHidden();
  await context.setOffline(false);
  await expect(tablet.getByText('Dispečink toto zařízení odhlásil.')).toBeVisible({ timeout: 15_000 });
  await shot(tablet, 'ridic-odhlasen');
  await tablet.reload();
  await expect(tablet.getByLabel('Heslo')).toBeVisible();

  // Klíč stačí sám, bez jména a hesla.
  await tablet.getByRole('button', { name: 'Použít přístupový klíč' }).click();
  await expect(tablet.getByTestId('connection')).toHaveText('Spojeno s dispečinkem');
  await expect(tablet.getByRole('button', { name: 'Jsem na místě' })).toBeVisible();
  expect(server.sql("select count(*) from events where kind = 'enroute'")).toBe('1');
  // Poslední způsob ověření odebrat nejde.
  await tablet.getByRole('button', { name: /Jan Novotný/ }).click();
  await tablet.getByLabel('Změnu potvrďte svým heslem').fill('demo1234');
  await tablet.getByRole('button', { name: /Odebrat: Přístupový klíč/ }).click();
  await expect(tablet.getByRole('alert')).toContainText('Poslední způsob');

  await desk.getByRole('button', { name: 'Protokol' }).click();
  const log = desk.getByTestId('audit');
  await expect(log.filter({ hasText: 'Odhlášení na dálku' })).toContainText('Jan Novotný');
  await expect(log.filter({ hasText: 'Zobrazení převozů dne' }).first()).toContainText('Dispečer');
  await shot(desk, 'dispecink-protokol');
  await desk.getByRole('button', { name: 'Převozy', exact: true }).click();
  await desk.getByTestId('row').filter({ hasText: 'p. Macek' }).getByRole('button', { name: 'Upravit' }).click();
  await desk.getByRole('button', { name: 'Kdo převoz viděl a měnil' }).click();
  await expect(log.filter({ hasText: 'Převoz v zařízení řidiče' }).first()).toContainText('Jan Novotný');
  await expect(log.filter({ hasText: 'Zobrazení převozů dne' }).first()).toBeVisible();
});

test('kdo má den otevřený, je v historii i u převozu založeného později', async ({ browser }) => {
  const { request } = await browser.newContext({ storageState: `${server.maps}/desk.json` });
  const api = `${server.url}/api/dispecink`;
  const day = server.sql("select (now() at time zone 'Europe/Prague')::date::text");
  const views = () => server.sql(`select count(*) from audit where action = 'Zobrazení převozů dne' and day = '${day}'`);
  await request.get(`${api}/day?day=${day}`);
  const before = views();
  await request.get(`${api}/day?day=${day}`);
  expect(views()).toBe(before);
  const { transports } = await (await request.get(`${api}/day?day=${day}`)).json();
  const created = await request.post(`${api}/transports`, { data: [{ ...transports[0], patient: 'p. Pozdní', patient_id: null, trip_id: null, driver_id: null }] });
  expect(created.ok(), await created.text()).toBe(true);
  await request.get(`${api}/day?day=${day}`);
  const id = server.sql("select id from transports where patient = 'p. Pozdní'");
  const history = await (await request.get(`${api}/audit?transport=${id}`)).json();
  // Zobrazení může být víc, samo se obnovuje i okno z předchozího testu.
  expect([...new Set(history.map((r: { action: string }) => r.action))]).toEqual(['Zobrazení protokolu', 'Zobrazení převozů dne', 'Založení převozu']);
});

test('hádání kódu se zablokuje', async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: `${server.url}` });
  await api.post('/api/dispecink/login', { data: { login: 'dispecer', password: 'demo1234' } });
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) {
    codes.push((await api.post('/api/dispecink/login/totp', { data: { code: '000000' } })).status());
    await api.post('/api/dispecink/login', { data: { login: 'dispecer', password: 'demo1234' } });
  }
  expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
});
