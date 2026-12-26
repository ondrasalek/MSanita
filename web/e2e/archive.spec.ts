import { expect, test } from '@playwright/test';
import { dispatcher, driver, reading, Server, shot, startShift } from './setup.ts';

const server = new Server(8807);
test.beforeAll(() => server.start());
test.afterAll(() => server.dispose());
test.describe.configure({ mode: 'serial' });

test('společná cesta dvou pacientů, archiv podle ID a export pro pojišťovnu', async ({ browser }) => {
  server.sql('update transports set driver_id = null');
  const [desk, tablet] = await Promise.all([dispatcher(browser, server), driver(browser, server, 'jan')]);
  await startShift(tablet, '1000');

  await desk.getByRole('button', { name: 'Nový převoz' }).click();
  const form = desk.getByRole('dialog');
  await form.getByLabel('Čas vyzvednutí').fill('08:00');
  await form.getByLabel('Odkud').fill('Lukov DS');
  await form.getByLabel('Kam').fill('KNTB Zlín');
  await form.getByRole('button', { name: 'Přidat dalšího pacienta' }).click();
  const first = form.getByRole('group', { name: 'Pacient 1' });
  const second = form.getByRole('group', { name: 'Pacient 2' });
  // Známého pacienta nabídne evidence, nový dostane vlastní kartu.
  await first.getByLabel('Pacient').fill('Macek');
  const option = await first.locator('option', { hasText: '111' }).first().getAttribute('value');
  await first.getByLabel('Pacient').fill(option!);
  await expect(first.getByText('Karta pacienta')).toBeVisible();
  await expect(first.getByLabel('Pacient')).toHaveValue('p. Macek');
  await first.getByLabel('Číslo pojištěnce').fill('051231/1234');
  await second.getByLabel('Pacient').fill('=pí Nová');
  await second.getByLabel('Kód pojišťovny').fill('111');
  await second.getByLabel('Číslo pojištěnce').fill('0512311234');
  await form.getByRole('combobox', { name: 'Řidič' }).selectOption('Jan Novotný');
  await shot(desk, 'dispecink-spolecna-cesta');
  await form.getByRole('button', { name: 'Vytvořit společnou cestu' }).click();
  // Dva lidé nemohou mít stejné číslo a nic se nesmí uložit napůl.
  await expect(form.getByRole('alert')).toContainText('už v evidenci je');
  expect(server.sql("select count(*) from transports where pickup = '08:00'")).toBe('0');
  await second.getByLabel('Číslo pojištěnce').fill('505505505');
  await form.getByRole('button', { name: 'Vytvořit společnou cestu' }).click();
  await expect(form).toBeHidden();

  // Změna času platí pro celou cestu.
  await desk.getByRole('button', { name: 'Převozy', exact: true }).click();
  const row = desk.getByTestId('row').filter({ hasText: 'pí Nová' });
  await expect(row).toContainText('Společná cesta C');
  await row.getByRole('button', { name: 'Upravit' }).click();
  await form.getByLabel('Čas vyzvednutí').fill('08:15');
  await form.getByRole('button', { name: 'Uložit změny' }).click();
  await expect(form).toBeHidden();
  expect(server.sql("select count(distinct trip_id), count(*) from transports where pickup = '08:15'")).toBe('1|2');

  // Řidič klepne jednou, krok i jeho vrácení platí oběma. Číslo pojištěnce v zařízení není.
  const snapshot = await (await tablet.request.get(`${server.url}/api/ridic/snapshot`)).text();
  expect(snapshot).toContain('pí Nová');
  expect(snapshot).not.toContain('505505505');
  const card = tablet.getByTestId('transport').filter({ hasText: 'p. Macek' }).first();
  await expect(card).toContainText('08:15');
  await expect(card).toContainText('Jede společně');
  await shot(tablet, 'ridic-spolecna-cesta');
  await card.getByRole('button', { name: 'Výjezd', exact: true }).click();
  await reading(tablet, '1010', 'Zapsat výjezd');
  await expect(tablet.getByTestId('onboard')).toHaveText('2');
  await tablet.getByRole('button', { name: /Vrátit krok/ }).click();
  await tablet.getByRole('button', { name: 'Vrátit krok', exact: true }).click();
  await expect(tablet.getByTestId('onboard')).toHaveText('0');
  await card.getByRole('button', { name: 'Výjezd', exact: true }).click();
  await reading(tablet, '1010', 'Zapsat výjezd');
  await card.getByRole('button', { name: 'Příjezd' }).click();
  await reading(tablet, '1022', 'Zapsat příjezd');
  await expect(tablet.getByTestId('onboard')).toHaveText('0');
  await expect(tablet.getByTestId('connection')).toHaveText('Spojeno s dispečinkem');

  await desk.getByRole('button', { name: 'Archiv' }).click();
  const rows = desk.getByTestId('archive');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('společně 2');
  await shot(desk, 'dispecink-archiv');
  await rows.filter({ hasText: 'p. Macek' }).getByRole('button', { name: /Historie pacienta/ }).click();
  await expect(rows).toHaveCount(1);
  await desk.getByLabel(/^Pacient/).fill('505505505');
  await desk.getByRole('button', { name: 'Hledat' }).click();
  await expect(rows.filter({ hasText: 'pí Nová' })).toHaveCount(1);

  const csv = await (await desk.request.get(`${server.url}/api/dispecink/archive.csv?insurer=111`)).text();
  const lines = csv.trim().split('\r\n');
  expect(lines).toHaveLength(3);
  expect(csv).toMatch(/^\ufeffDatum;Číslo cesty;ID pacienta;/);
  expect(csv).toContain(";p. Macek;051231/1234;111;Lukov DS;KNTB Zlín;");
  expect(csv).toContain(";'=pí Nová;505505/505;111;"); // vzorec se v Excelu nespustí
  for (const line of lines.slice(1)) expect(line).toContain(';12;2;');

  // Archiv i export jsou v historii konkrétního převozu.
  const id = server.sql("select id from transports where patient = '=pí Nová'");
  const history = await (await desk.request.get(`${server.url}/api/dispecink/audit?transport=${id}`)).json();
  const actions = history.map((r: { action: string }) => r.action);
  expect(actions).toContain('Zobrazení archivu');
  expect(actions).toContain('Export převozů');
  expect((await tablet.request.get(`${server.url}/api/dispecink/archive.csv`)).status()).toBe(401);
});

test('chybný čas polohy z iPhonu se nepoužije', async ({ browser }) => {
  const tablet = await driver(browser, server, 'petr');
  // iOS umí vrátit čas počítaný od roku 2001 místo 1970, tedy o 31 let zpátky.
  await tablet.addInitScript(() => {
    const watch = navigator.geolocation.watchPosition.bind(navigator.geolocation);
    navigator.geolocation.watchPosition = (ok, ...rest) => watch((p) => ok({ coords: p.coords, timestamp: p.timestamp - 978_307_200_000 } as GeolocationPosition), ...rest);
  });
  await tablet.reload();
  await startShift(tablet, '2000', '4A2 3000 Mercedes Sprinter');
  const count = (when: string) => server.sql(`select count(*) from positions p join shifts s on s.id = p.shift_id join users u on u.id = s.driver_id where u.login = 'petr' and ${when}`);
  await expect(() => expect(Number(count("p.at > now() - interval '1 minute'"))).toBeGreaterThan(0)).toPass({ timeout: 15_000 });
  expect(count("p.at < now() - interval '1 day'")).toBe('0');
});

test('nové oznámení zazvoní, staré po otevření ne', async ({ browser }) => {
  const [desk, tablet] = await Promise.all([dispatcher(browser, server), driver(browser, server, 'jan')]);
  await tablet.addInitScript(() => {
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      document.documentElement.dataset.tones = String(Number(document.documentElement.dataset.tones ?? 0) + (this.state === 'running' ? 1 : 0));
      return create.call(this);
    };
  });
  const tones = () => tablet.evaluate(() => Number(document.documentElement.dataset.tones ?? 0));
  const send = async (text: string) => {
    await desk.getByRole('button', { name: 'Zpráva řidičům' }).click();
    await desk.getByRole('dialog').getByRole('textbox').fill(text);
    await desk.getByRole('dialog').getByRole('button', { name: /Odeslat/ }).click();
    await expect(desk.getByRole('dialog')).toBeHidden();
  };
  const bell = tablet.getByTestId('unread');
  await send('První');
  // Nepřečtená mohou být i z předchozích testů, proto přesný počet.
  await expect(bell).toHaveText(server.sql("select count(*) from notifications n join users u on u.id = n.user_id where u.login = 'jan' and n.read_at is null"));
  await tablet.reload();
  await expect(bell).toBeVisible();
  await tablet.locator('header').click({ position: { x: 600, y: 5 } }); // první dotyk povolí zvuk
  expect(await tones()).toBe(0);
  await send('Druhá');
  await expect.poll(tones).toBe(6);
});
