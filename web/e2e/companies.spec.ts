import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { Server, shot, signIn } from './setup.ts';

const server = new Server(8808);
test.beforeAll(() => server.start());
test.afterAll(() => server.dispose());
test.describe.configure({ mode: 'serial' });

const PASSWORD = 'dlouhe-heslo-123';
const today = () => server.sql("select (now() at time zone 'Europe/Prague')::date::text");
const inB = (sql: string) => server.sql(`set search_path to firma_beta; ${sql}`);
const patient = { patient: 'p. Společný', insured_no: '505505505', phone: '', insurer: '111', mobility: 'sedici', oxygen: false, escorts: 0, note: '' };
const trip = (day: string, more: object) => ({ ...patient, day, pickup: '09:00', arrive_by: null, from_name: 'KNTB Zlín', from_lat: null, from_lon: null, to_name: 'Doma', to_lat: null, to_lon: null, driver_id: null, ...more });

test('provozovatel založí firmu a ta nevidí nic z první', async ({ browser, playwright }) => {
  // Správcovský panel chce druhé ověření i tam, kde ho zbytek aplikace nevyžaduje.
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await signIn(page, `${server.url}/sprava/`, 'spravce');
  await expect(page.getByRole('heading', { name: 'Zabezpečte svůj účet' })).toBeVisible();
  await page.getByRole('button', { name: /Přístupový klíč/ }).click();
  await page.getByRole('button', { name: 'Nová firma' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Název firmy').fill('Sanitky Beta');
  await form.getByLabel('Kód firmy').fill('beta');
  await form.getByLabel('Jméno', { exact: true }).fill('Beta Dispečer');
  await form.getByLabel('Počáteční heslo').fill(PASSWORD);
  await expect(form).toContainText('dispecer@beta');
  await form.getByRole('button', { name: 'Založit firmu' }).click();
  await expect(page.getByTestId('company')).toHaveCount(2);
  await shot(page, 'sprava');
  const seen = await (await page.request.get(`${server.url}/api/spravce/companies`)).text();
  expect(seen).not.toContain('Macek');
  for (const path of ['dispecink/overview', 'ridic/snapshot']) expect((await page.request.get(`${server.url}/api/${path}`)).status()).toBe(401);

  const context = () => playwright.request.newContext({ baseURL: `${server.url}/api/` });
  const [a, b] = [await context(), await context()];
  const login = (api: APIRequestContext, name: string, password: string, app = 'dispecink') =>
    api.post(`${app}/login${name.includes('@') ? `?firma=${name.split('@')[1]}` : ''}`, { data: { login: name, password } });
  expect((await login(a, 'dispecer', 'demo1234')).status()).toBe(200);
  expect((await login(b, 'dispecer@beta', 'demo1234')).status()).toBe(401); // heslo stejnojmenného účtu první firmy
  expect((await login(b, 'dispecer@neni', 'demo1234')).status()).toBe(401);
  expect((await login(b, 'dispecer@beta', PASSWORD)).status()).toBe(200);
  expect((await b.get('spravce/companies')).status()).toBe(401);

  // Stejná SPZ, místo, login i číslo pojištěnce v obou firmách nevadí a neprozradí se.
  const day = today();
  const ok = async (r: Promise<{ ok(): boolean; text(): Promise<string> }>) => expect((await r).ok(), await (await r).text()).toBe(true);
  await ok(a.post('dispecink/transports', { data: [trip(day, { patient: 'p. Tajný A' })] }));
  await ok(b.post('dispecink/vehicles', { data: { id: null, plate: '6Z1 4702', name: 'Beta', active: true } }));
  await ok(b.post('dispecink/places', { data: { id: null, name: 'KNTB Zlín', address: '', lat: 49, lon: 17 } }));
  await ok(b.post('dispecink/users', { data: { id: null, login: 'jan', name: 'Beta Řidič', role: 'ridic', active: true, password: PASSWORD } }));
  await ok(b.post('dispecink/transports', { data: [trip(day, { patient: 'p. Beta' })] }));

  // Nic z první firmy, ani čtením, ani hledáním.
  const driver = await context();
  expect((await login(driver, 'jan@beta', PASSWORD, 'ridic')).status()).toBe(200);
  const reads = await Promise.all([
    b.get('dispecink/overview'), b.get(`dispecink/day?day=${day}`), b.get('dispecink/archive'), b.get('dispecink/archive.csv'),
    b.get('dispecink/patients?q=p.'), b.get('dispecink/patients?q=505505505'), b.get('dispecink/audit'), driver.get('ridic/snapshot'),
  ]);
  for (const r of reads) {
    expect(r.status(), r.url()).toBe(200);
    const text = await r.text();
    for (const foreign of ['Tajný', 'Macek', 'Novák', 'Petr Svoboda', '4A2 3000', 'FN Olomouc']) expect(text, `${r.url()} ${foreign}`).not.toContain(foreign);
  }

  // Známé ID z první firmy je pro druhou neplatné, v adrese i uvnitř dat.
  const id = (sql: string) => server.sql(sql);
  const secret = JSON.parse(id("select row_to_json(t) from transports t where patient = 'p. Tajný A'"));
  const jan = id("select id from users where login = 'jan'");
  const shift = randomUUID();
  server.sql(`insert into shifts (id, driver_id, vehicle_id, started_at) select '${shift}', '${jan}', id, now() from vehicles limit 1`);
  const everything = () => id("select md5(string_agg(x, '')) from (select t::text x from transports t union all select u::text from users u union all select p::text from patients p union all select s::text from shifts s union all select l::text from places l union all select e::text from events e order by 1) q");
  const before = everything();
  const beta = JSON.parse(inB("select row_to_json(t) from transports t where patient = 'p. Beta'"));
  const rejected = await Promise.all([
    b.put(`dispecink/transports/${secret.id}/${secret.version}`, { data: { ...secret, note: 'x' } }),
    b.delete(`dispecink/transports/${secret.id}/${secret.version}`),
    b.post('dispecink/transports', { data: [trip(day, { insured_no: '', driver_id: jan })] }),
    b.post('dispecink/transports', { data: [trip(day, { insured_no: '', patient_id: secret.patient_id })] }),
    b.post('dispecink/transports', { data: [trip(day, { insured_no: '', trip_id: secret.trip_id + 500 })] }),
    b.put(`dispecink/transports/${beta.id}/${beta.version}`, { data: { ...beta, driver_id: jan } }),
    b.post(`dispecink/shifts/${shift}/close`, { data: { odometer: 5, place: 'X' } }),
    b.post(`dispecink/users/${jan}/logout`, { data: {} }),
    b.post(`dispecink/users/${jan}/reset`, { data: {} }),
  ]);
  expect(rejected.map((r) => r.status()).filter((s) => s < 400)).toEqual([]);
  await b.post('dispecink/users', { data: { id: jan, login: 'hacker', name: 'X', role: 'ridic', active: false, password: PASSWORD } });
  await b.delete(`dispecink/places/${id('select id from places limit 1')}`);
  const at = new Date().toISOString();
  await driver.post('ridic/sync', { data: { events: [{ id: randomUUID(), shift_id: shift, kind: 'shift_end', at, odometer: 9 }, { id: randomUUID(), shift_id: randomUUID(), kind: 'shift_start', at, odometer: 1, vehicle_id: id('select id from vehicles limit 1') }], positions: [{ shift_id: shift, at, lat: 1, lon: 1 }] } });
  expect(everything()).toBe(before);
  expect(server.sql(`select count(*) from positions where shift_id = '${shift}'`)).toBe('0');

  // Token jedné firmy neplatí s předponou druhé.
  const cookie = (await a.storageState()).cookies.find((c) => c.path === '/api/dispecink')!.value;
  for (const forged of [`beta.${cookie}`, `sprava.${cookie}`]) {
    const r = await (await context()).get('dispecink/overview', { headers: { cookie: `sid=${forged}` } });
    expect(r.status()).toBe(401);
  }

  // Vypnutí firmy odhlásí její lidi hned, první firmy se netýká.
  await page.getByTestId('company').filter({ hasText: 'Beta' }).click();
  await form.getByLabel('Firma je aktivní').uncheck();
  await form.getByRole('button', { name: 'Uložit' }).click();
  await expect(page.getByTestId('company').filter({ hasText: 'Beta' })).toContainText('vypnutá');
  for (const r of [await b.get('dispecink/overview'), await driver.get('ridic/snapshot')]) {
    expect(r.status()).toBe(401);
    expect((await r.json()).revoked).toBe(true);
  }
  expect((await login(b, 'dispecer@beta', PASSWORD)).status()).toBe(403);
  expect((await a.get('dispecink/overview')).status()).toBe(200);

  // Po zapnutí a restartu firma funguje dál a obnovu přístupu vidí ve svém protokolu.
  await page.getByTestId('company').filter({ hasText: 'Beta' }).click();
  await form.getByLabel('Firma je aktivní').check();
  await form.getByRole('button', { name: 'Uložit' }).click();
  await expect(form).toBeHidden();
  await page.getByTestId('company').filter({ hasText: 'Beta' }).click();
  await form.getByRole('button', { name: 'Obnovit přístup' }).click();
  await form.getByLabel('Nové heslo').fill(`${PASSWORD}-nove`);
  await form.getByRole('button', { name: 'Nastavit nové heslo' }).click();
  await expect(form.getByRole('status')).toContainText('Hotovo');

  // Dalšího dispečera přidá provozovatel i dispečer firmy, existující účet tím přepsat nejde.
  const add = async (login: string) => {
    await form.getByRole('button', { name: 'Přidat dispečera' }).click();
    await form.getByLabel('Jméno a příjmení').fill('Beta Druhá');
    await form.getByLabel('Přihlašovací jméno').fill(login);
    await form.getByLabel('Počáteční heslo').fill(PASSWORD);
    await form.getByRole('button', { name: 'Vytvořit dispečera' }).click();
  };
  await add('dispecer');
  await expect(form.getByText('Toto přihlašovací jméno už ve firmě někdo má.')).toBeVisible();
  await add('druha');
  await expect(form.getByRole('status')).toContainText('druha@beta');
  await shot(page, 'sprava-dispecer');
  expect((await a.post('spravce/companies/dispatchers', { data: { code: 'beta', login: 'x', name: 'X', password: PASSWORD } })).status()).toBe(401);
  const second = await browser.newPage();
  await second.goto(`${server.url}/dispecink/`);
  await second.getByLabel('Přihlašovací jméno').fill('druha@beta');
  await second.getByLabel('Heslo').fill(PASSWORD);
  await second.getByRole('button', { name: 'Přihlásit' }).click();
  await second.getByRole('button', { name: 'Správa' }).click();
  await second.getByRole('button', { name: 'Přidat: Dispečeři' }).click();
  await second.getByLabel('Jméno a příjmení').fill('Beta Třetí');
  await second.getByLabel('Přihlašovací jméno').fill('treti');
  await second.getByLabel('Heslo').fill(PASSWORD);
  await second.getByRole('button', { name: 'Uložit' }).click();
  await expect(second.getByRole('dialog')).toBeHidden();
  await shot(second, 'dispecink-sprava');
  expect(inB("select role from users where login = 'treti'")).toContain('dispecink');
  await server.stop();
  await server.start();
  expect((await login(b, 'dispecer@beta', PASSWORD)).status()).toBe(401);
  expect((await login(b, 'dispecer@beta', `${PASSWORD}-nove`)).status()).toBe(200);
  const audit = await (await b.get('dispecink/audit')).json();
  expect(audit.find((r: { action: string }) => r.action === 'Provozovatel: obnova přístupu').user_name).toBe('Provozovatel');
});

test('klíč uživatele druhé firmy najde správnou firmu', async ({ browser }) => {
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await page.goto(`${server.url}/dispecink/`);
  await page.getByLabel('Přihlašovací jméno').fill('dispecer@beta');
  await page.getByLabel('Heslo').fill(`${PASSWORD}-nove`);
  await page.getByRole('button', { name: 'Přihlásit' }).click();
  await page.getByRole('button', { name: 'Zabezpečení' }).click();
  await page.getByLabel('Změnu potvrďte svým heslem').fill(`${PASSWORD}-nove`);
  await page.getByRole('button', { name: 'Přidat klíč nebo kódy' }).click();
  await page.getByRole('button', { name: /Přístupový klíč/ }).click();
  await expect(page.getByRole('button', { name: /Odebrat: Přístupový klíč/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Odhlásit' }).click();
  await page.getByRole('button', { name: 'Použít přístupový klíč' }).click();
  await expect(page.getByText('Sanitky Beta')).toBeVisible();
});
