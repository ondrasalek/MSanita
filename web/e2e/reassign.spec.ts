import { expect, test, type Page } from '@playwright/test';
import { dispatcher, driver, reading, Server, startShift } from './setup.ts';

const server = new Server(8804);
test.beforeAll(() => server.start());
test.afterAll(() => server.dispose());
test.describe.configure({ mode: 'serial' });

const reassign = async (desk: Page, patient: string, to: string) => {
  await desk.getByRole('button', { name: 'Převozy', exact: true }).click();
  await desk.getByTestId('row').filter({ hasText: patient }).getByRole('button', { name: 'Upravit' }).click();
  await desk.getByRole('dialog').getByRole('combobox', { name: 'Řidič' }).selectOption(to);
  await desk.getByRole('button', { name: 'Uložit změny' }).click();
  await expect(desk.getByRole('dialog')).toBeHidden();
};
const card = (page: Page, patient: string) => page.getByTestId('transport').filter({ hasText: patient });

test('převoz přeřazený během cesty k pacientovi přejde na druhého řidiče', async ({ browser }) => {
  const [desk, a, b] = await Promise.all([dispatcher(browser, server), driver(browser, server, 'jan'), driver(browser, server, 'petr')]);
  await startShift(a, '1000');
  await startShift(b, '2000', '4A2 3000 Mercedes Sprinter');
  await a.getByRole('button', { name: 'Vyrazit k pacientovi' }).click();
  await expect(desk.getByTestId('live').filter({ hasText: 'Jan Novotný' })).toContainText('Jede k pacientovi: p. Macek');

  await reassign(desk, 'p. Macek', 'Petr Svoboda');
  await expect(card(a, 'p. Macek')).toBeHidden();
  await expect(card(b, 'p. Macek').getByRole('button', { name: 'Výjezd', exact: true })).toBeVisible();
  await desk.getByRole('button', { name: 'Přehled' }).click();
  await expect(desk.getByTestId('live').filter({ hasText: 'Jan Novotný' })).not.toContainText('Macek');
});

test('převoz odvezený offline původním řidičem nemůže ukončit nový řidič', async ({ browser }) => {
  const [desk, a, b] = await Promise.all([dispatcher(browser, server), driver(browser, server, 'jan'), driver(browser, server, 'petr')]);
  await a.context().setOffline(true);
  await card(a, 'p. Novák').getByRole('button', { name: 'Výjezd', exact: true }).click();
  await reading(a, '1005', 'Zapsat výjezd');
  await reassign(desk, 'p. Novák', 'Petr Svoboda');
  await b.getByRole('button', { name: 'Převozy' }).click();
  await card(b, 'p. Novák').getByRole('button').first().click();
  await expect(card(b, 'p. Novák').getByRole('button', { name: 'Výjezd', exact: true })).toBeVisible();

  await a.context().setOffline(false);
  await expect(card(b, 'p. Novák')).toContainText('Pacient ve voze', { timeout: 20_000 });
  await expect(card(b, 'p. Novák')).toContainText('Veze jiný řidič');
  await expect(card(b, 'p. Novák').getByRole('button', { name: 'Příjezd', exact: true })).toBeHidden();
  await desk.getByRole('button', { name: /Oznámení/ }).click();
  await expect(desk.getByText('Pozor: převoz vykonal původní řidič')).toBeVisible();

  await card(a, 'p. Novák').getByRole('button', { name: 'Příjezd', exact: true }).click();
  await reading(a, '1080', 'Zapsat příjezd');
  await a.getByRole('button', { name: 'Kniha jízd' }).click();
  await expect(a.getByTestId('logbook-sum')).toContainText('Plné75 km');
  await expect(card(b, 'p. Novák')).toContainText('Hotovo');
});
