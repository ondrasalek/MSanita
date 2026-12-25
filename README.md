# MSANITA

Webová aplikace pro zdravotnickou dopravní službu: dispečink plánuje převozy pacientů, řidič je plní v telefonu nebo tabletu, i bez signálu. Vychází z návrhu v autorově bakalářské práci.

![Dispečink: sanity na mapě](docs/dispecink.png)

![Řidič: převoz, který právě probíhá](docs/ridic.png)

> **Ukázkový projekt, ne certifikovaný software.** Zpracovává údaje o zdravotním stavu. Před provozem se skutečnými pacienty si přečtěte [Bezpečnost a GDPR](docs/BEZPECNOST-A-GDPR.md).

- **Řidič** `/ridic/`: PWA pro tablet nebo telefon. Převozy, Výjezd/Příjezd, kniha jízd, GPS, mapa bez signálu.
- **Dispečink** `/dispecink/`: sanity na mapě i v tabulce, zadávání převozů, knihy jízd, zprávy řidičům, archiv s exportem, protokol přístupů, správa.
- **Správa firem** `/sprava/`: víc firem v jedné instalaci, pro provozovatele.

## Spuštění

Celé v kontejnerech (OrbStack nebo Docker):

```sh
scripts/map.sh 20261224          # mapa Zlín–Olomouc–Brno, 127 MB
docker compose up -d --build     # po změně kódu spustit znovu
```

Na mobilu přes Tailscale (platné HTTPS, jen pro vlastní zařízení):

```sh
tailscale serve --bg 8787        # vypíše adresu https://<počítač>.<tailnet>.ts.net
```

Telefon musí mít zapnutý Tailscale. Vypnutí: `tailscale serve --https=443 off`.

Vývoj bez kontejneru aplikace (Rust, Node 24): `docker compose up -d --wait db`, `cp .env.example server/.env`, `npm install && npm run build` ve `web/` a `cargo run` v `server/`.

http://localhost:8787/dispecink/ (`dispecer`) a http://localhost:8787/ridic/ (`jan`, `petr`), heslo vždy `demo1234`.
Obě aplikace jdou otevřít v jednom prohlížeči.

Ukázkové převozy se vytvoří jen jednou, na den prvního spuštění. Čistý začátek (smaže celou databázi): `docker compose down -v && docker compose up -d --wait` a znovu spustit server.

Vývoj s okamžitým překreslením: běžící server a `npm run dev:ridic` (port 5301) nebo `npm run dev:dispecink` (5302).

## Testy

```sh
(cd server && cargo test)
(cd web && npm test && npm run build && npm run e2e)   # e2e potřebuje cargo build, obě stažené mapy (20261220, 20261224) a databázi
```

## Jak to drží pohromadě

```
řidič (React PWA)                      server (Rust, axum)            dispečink (React)
SQLite v OPFS: snímek + fronta  ──►  POST /sync   ─┐
                                ◄──  GET /snapshot ├─ PostgreSQL ──►  GET /overview, /day
mapa PMTiles v OPFS             ◄──  /map (Range) ─┘             ◄──  zápis převozů
                                ◄──  SSE „něco se změnilo“       ──►
```

- **Dispečer vlastní plán** (`transports`), **řidič vlastní skutečnost** (`events`, jen přibývají). Nepřepisují si data navzájem.
- Každý záznam řidiče se nejdřív uloží do SQLite v zařízení a má vlastní UUID, opakované odeslání nic nezdvojí.
- Když dispečer zruší nebo přeřadí převoz, který už řidič bez signálu veze, záznam se přijme a dispečink dostane upozornění.
- Kniha jízd se počítá z událostí (`web/shared/logbook.ts`) mezi stavy tachometru. Platí tachometr potvrzený řidičem, GPS jen předvyplňuje.
- Každá firma má v Postgresu vlastní schéma (`firma_kod`) a server pro ni vlastní připojení, které jiné schéma nevidí (`server/src/companies.rs`). Účty dalších firem se přihlašují s příponou: `jan@kod`. Migrace běží při startu pro každou firmu.
- Každý pacient má kartu s ID (`P1001`) a každá cesta číslo (`C1001`). Společná cesta je víc převozů se stejným číslem, každý pacient má vlastní stav i pojišťovnu, řidič klepne jednou.
- Ukládají se přesné časy, na 5 minut nahoru se zaokrouhluje jen zobrazení.
- Nová mapa: `scripts/map.sh RRRRMMDD` (datum z https://maps.protomaps.com/builds/). Aplikace ji sama nabídne.

## Nasazení

GPS, offline režim i oznámení fungují **jen přes HTTPS** (nebo na localhost). Na `http://192.168…` se aplikace řidiče nespustí.
Před server patří proxy s certifikátem, například Caddy:

```
sanita.example.cz {
  reverse_proxy 127.0.0.1:8787
}
```

Pro veřejný provoz je `compose.coolify.yml` (Coolify nebo jakýkoli Docker Compose za HTTPS proxy, která přepisuje `X-Forwarded-For`). Proměnné:

```sh
PUBLIC_URL=https://sanita.example.cz   # vážou se na ni přístupové klíče, později neměnit
ADMIN_PASSWORD=…          # alespoň 12 znaků, účet admin (dispečer hlavní firmy)
OPERATOR_PASSWORD=…       # alespoň 12 znaků, účet spravce pro /sprava/, bez něj je panel nepřístupný
DATABASE_URL=postgres://… # samostatný Postgres 17+, v Coolify s denní zálohou do S3 na jiný server
MAP_VERSION=20261224      # čerstvé datum z https://maps.protomaps.com/builds/, starší se mažou
VAPID_SUBJECT=mailto:…    # kontakt pro push služby
KEEP_POSITIONS_DAYS=30    # mazání poloh
KEEP_PATIENTS_DAYS=       # odstranění údajů o pacientech, lhůtu určí správce údajů
KEEP_AUDIT_DAYS=          # mazání protokolu přístupů
```

Druhé ověření je povinné: každý si při prvním přihlášení nastaví přístupový klíč nebo kódy z aplikace. **Přihlaste se jako `admin` hned po nasazení** a přidejte si dva způsoby. Když o ně přijde jediný dispečer, pomůže jen databáze:

```sql
delete from passkeys where user_id = (select id from users where login = 'admin');
update users set totp_secret = null where login = 'admin';
```

## Omezení

- Export převozů je CSV jako podklad pro vyúčtování, **ne datové rozhraní pojišťoven** (dávky KDAVKA): chybí kódy výkonů, IČP ani číslo žádanky aplikace neeviduje. Km se u společné jízdy uvádějí u každého pacienta, sloupec „Pacientů společně“ říká, kolik jich ve voze bylo.

- PWA nemůže sledovat polohu, když je displej zhasnutý nebo je v popředí jiná aplikace (třeba navigace). Aplikace proto drží displej rozsvícený. Trvalé sledování by vyžadovalo nativní obal (Capacitor/Tauri).
- Doručení oznámení při zavřené aplikaci (Web Push) zatím není ověřené na skutečném zařízení.
- Uzavřená kniha jízd se neposílá e-mailem, dispečink ji má hned v aplikaci a jde vytisknout.
- Tlačítko Navigovat předá zvolené aplikaci jen souřadnice cíle, ne jméno pacienta. „Výchozí v telefonu“ funguje na iPhonu od iOS 18.4 v EU a na Androidu.
- Bezpečnostní omezení a povinnosti provozovatele: [Bezpečnost a GDPR](docs/BEZPECNOST-A-GDPR.md).

## Licence

[MIT](LICENSE). Mapová data © přispěvatelé [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL), podklad a ikony mapy [Protomaps](https://github.com/protomaps/basemaps-assets), písma Noto Sans a Figtree (SIL OFL 1.1).
