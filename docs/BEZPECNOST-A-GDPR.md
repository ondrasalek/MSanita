# Bezpečnost a GDPR

Výsledek vlastní revize kódu z 25. 12. 2026. Nejde o penetrační test ani o právní posouzení.
Aplikace zpracovává **údaje o zdravotním stavu** (zvláštní kategorie, čl. 9 GDPR) a **polohu zaměstnanců**.
Provozovatel je správcem údajů a před ostrým provozem musí splnit body označené „zbývá“.

## Co je zabezpečené

| Oblast | Řešení |
|---|---|
| Hesla | Argon2, nová alespoň 12 znaků, po 10 chybách účet 5 minut stojí, strop na souběžná ověření |
| Přihlášení | Náhodný token, v databázi jen jeho hash. Cookie HttpOnly, Secure, SameSite=Strict, oddělená pro řidiče a dispečink. Dispečink 12 hodin, řidič 30 dní |
| Oprávnění | Každý požadavek ověřuje roli na serveru. Řidič zapisuje jen do vlastní směny a k převozům, které měl přidělené |
| Vstupy | SQL jen s parametry, omezení i v databázi, tělo požadavku do 2 MB |
| Prohlížeč | Content-Security-Policy bez cizích zdrojů, HSTS, zákaz vložení do rámu |
| Volání ven | Server volá jen známé push služby (ochrana proti SSRF). Žádná analytika, mapa i písma jsou z vlastního serveru |
| Ztracené zařízení | Vypnutí účtu nebo nové heslo zruší všechna přihlášení |

## Co revize našla a co je opravené

- Řidič dostával do zařízení jména, poznámky a pohyblivost pacientů svých kolegů. Teď vidí jen čas, trasu a řidiče.
- Dispečink zůstával přihlášený 30 dní, teď 12 hodin.
- Přihlašování šlo použít k zahlcení serveru.
- Server šel spustit s prázdným heslem správce.
- Údaje se nikdy nemazaly. Teď jde nastavit lhůty `KEEP_POSITIONS_DAYS` a `KEEP_PATIENTS_DAYS`.

## Známá rizika

- **Data v zařízení řidiče nejsou šifrovaná aplikací.** Zařízení musí mít zámek a šifrování systému. Vypnutí účtu data z ukradeného zařízení na dálku nesmaže, smaže je jen odhlášení.
- **Chybí protokol o přístupech.** U převozu je vidět jen poslední, kdo ho změnil, ne kdo si údaje prohlížel.
- **Každý dispečer je i správce** (zakládá účty, mění hesla). Chybí dvoufázové ověření.
- Kdo zná přihlašovací jméno, může účet opakovaně na 5 minut zablokovat.
- Závislost `crypto-bigint` 0.5 (podepisování oznámení, z knihovny `web-push`) má hlášenou slabinu v časování [RUSTSEC-2026-0387](https://rustsec.org/advisories/RUSTSEC-2026-0387), oprava čeká na `web-push`. V ohrožení by byl nanejvýš klíč k oznámením, ne údaje pacientů. Knihovna `chrono` už není udržovaná (RUSTSEC-2026-0543). `npm audit` hlásí 4 středně závažné nálezy jen v nástrojích pro sestavení, v aplikaci samotné žádný.

## Jaké údaje se zpracovávají

| Údaj | Proč | Kde |
|---|---|---|
| Pacient: jméno, telefon, pojišťovna, adresy, pohyblivost, kyslík, poznámka | Provedení převozu | Server, zařízení přiděleného řidiče (7 dní zpět a dopředu) |
| Řidič: jméno, směny, stav tachometru | Kniha jízd | Server, zařízení |
| Poloha vozidla | Řízení převozů | Server, **jen během směny**. Mimo směnu zůstává v zařízení |

Třetím stranám jde jen toto:
- **Apple, Google, Mozilla, Microsoft:** obecný text oznámení („Nový převoz“) bez údajů o pacientovi.
- **Zvolená navigace:** souřadnice cíle, a to až po klepnutí na Navigovat. U převozu z domova jde o polohu bydliště.

## Co zbývá provozovateli

1. **Právní základ a záznamy o činnostech** (čl. 6, 9 a 30).
2. **Posouzení vlivu, DPIA** (čl. 35) a posouzení, zda je nutný pověřenec: jde o zdravotní údaje a sledování polohy.
3. **Lhůty uchování.** Určit je podle předpisů pro zdravotnickou dokumentaci, účetnictví a pojišťovny, pak nastavit `KEEP_*_DAYS`. Dokud nejsou nastavené, nemaže se nic. Mazání je nevratné a nevztahuje se na zálohy.
4. **Informovat pacienty a řidiče** (čl. 13 a 14), řidiče zvlášť o sledování polohy ve směně.
5. **Smlouva o zpracování** s poskytovatelem serveru (čl. 28).
6. **Žádosti o výpis, opravu a výmaz.** Opravu umí dispečink, výpis a výmaz jednoho pacienta se zatím dělá ručně v databázi.
7. **Protokol o přístupech, šifrované zálohy, šifrovaný disk serveru** a postup pro hlášení úniku do 72 hodin (čl. 33).

## Nahlášení chyby

Bezpečnostní chybu prosím nezveřejňujte v issue, použijte *Security → Report a vulnerability* na GitHubu.
