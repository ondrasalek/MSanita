import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';

const root = resolve(import.meta.dirname, '../..');
const psql = (db: string, sql: string) =>
  execFileSync('docker', ['compose', 'exec', '-T', 'db', 'psql', '-U', 'sanita', '-d', db, '-qAt', '-c', sql], { cwd: root }).toString().trim();

/** Vlastní server a databáze pro jeden soubor testů. */
export class Server {
  process?: ChildProcess;
  url: string;
  db: string;
  maps = join(mkdtempSync(join(tmpdir(), 'msanita-')), 'map');
  port: number;
  constructor(port: number) {
    this.port = port;
    this.url = `http://localhost:${port}`;
    this.db = `sanita_e2e_${port}`;
    mkdirSync(this.maps);
    psql('sanita', `drop database if exists ${this.db} with (force)`);
    psql('sanita', `create database ${this.db}`);
  }
  addMap(version: string) {
    linkSync(join(root, `data/map/${version}.pmtiles`), join(this.maps, `${version}.pmtiles`));
  }
  sql(query: string) {
    return psql(this.db, query);
  }
  async start(env: Record<string, string> = {}) {
    this.process = spawn(join(root, 'server/target/debug/msanita-server'), {
      cwd: join(root, 'server'),
      stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, DATABASE_URL: `postgres://sanita:sanita@localhost:5544/${this.db}`, BIND: `127.0.0.1:${this.port}`, DEMO_DATA: '1', COOKIE_SECURE: '0', REQUIRE_2FA: '0', PUBLIC_URL: this.url, MAP_DIR: this.maps, ...env },
    });
    await expect(async () => expect((await fetch(`${this.url}/ridic/`)).ok).toBe(true)).toPass({ timeout: 15_000 });
  }
  async stop() {
    const ended = new Promise((done) => this.process!.once('exit', done));
    this.process!.kill('SIGKILL');
    await ended;
  }
  /** Uklidí jen to, co tento test vytvořil. */
  async dispose() {
    await this.stop();
    psql('sanita', `drop database ${this.db} with (force)`);
    rmSync(join(this.maps, '..'), { recursive: true });
  }
}

export async function signIn(page: Page, url: string, login: string) {
  await page.goto(url);
  await page.getByLabel('Přihlašovací jméno').fill(login);
  await page.getByLabel('Heslo').fill('demo1234');
  await page.getByRole('button', { name: 'Přihlásit' }).click();
}

export async function driver(browser: Browser, server: Server, login = 'jan') {
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, permissions: ['geolocation'], geolocation: { latitude: 49.22826, longitude: 17.69849, accuracy: 5 } });
  const page = await context.newPage();
  await signIn(page, `${server.url}/ridic/`, login);
  await expect(page.getByTestId('connection')).toContainText('Spojeno');
  return page;
}

export async function dispatcher(browser: Browser, server: Server) {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signIn(page, `${server.url}/dispecink/`, 'dispecer');
  await expect(page.getByRole('button', { name: 'Nový převoz' })).toBeVisible();
  return page;
}

export async function startShift(page: Page, odometer: string, vehicle = '6Z1 4702 VW Transporter', place = 'KNTB Zlín') {
  await page.locator('select').selectOption(vehicle);
  await page.getByLabel('Stav tachometru').fill(odometer);
  await page.getByLabel('Kde vozidlo stojí').fill(place);
  await page.getByRole('button', { name: 'Začít směnu' }).click();
  await expect(page.getByTestId('onboard')).toHaveText('0');
}

/** Vyplní tachometr v otevřeném dialogu a potvrdí. */
export async function reading(page: Page, odometer: string, confirm: string) {
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Stav tachometru').fill(odometer);
  await dialog.getByRole('button', { name: confirm }).click();
  await expect(dialog).toBeHidden();
}

export const SHOTS = process.env.SHOTS;
export const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};
