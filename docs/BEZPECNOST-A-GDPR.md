# Bezpečnost a GDPR

Výsledek vlastní revize kódu z 25. 12. 2026. Nejde o penetrační test ani o právní posouzení.
Aplikace zpracovává **údaje o zdravotním stavu** (zvláštní kategorie, čl. 9 GDPR) a **polohu zaměstnanců**.
Provozovatel je správcem údajů a před ostrým provozem musí splnit body označené „zbývá“.

## Co je zabezpečené

| Oblast | Řešení |
|---|---|
| Hesla | Argon2, nová alespoň 12 znaků, po 10 chybách přihlášení heslem 15 minut stojí, omezení i podle IP adresy |
| Druhé ověření | Povinné. Přístupový klíč (passkey, odolný proti podvrženým stránkám) nebo jednorázový kód. Každý kód platí jednou, po 5 chybách pauza 15 minut. Změnu potvrzuje heslo |
| Protokol | Kdo a kdy si zobrazil den s převozy, komu se převoz stáhl do zařízení, kdo co změnil, přihlášení i neúspěšná, s IP adresou. I vyhledání pacienta, archiv a export. V detailu převozu je historie jednoho pacienta |
| Přihlášení | Náhodný token, v databázi jen jeho hash. Cookie HttpOnly, Secure, SameSite=Strict, oddělená pro řidiče a dispečink. Dispečink 12 hodin, řidič 30 dní |
| Oprávnění | Každý požadavek ověřuje roli na serveru. Řidič zapisuje jen do vlastní směny a k převozům, které měl přidělené |
| Oddělení firem | Každá firma má vlastní schéma v databázi a vlastní připojení. Provozovatel v panelu vidí jen počty a účty dispečerů, ne pacienty. Jeho zásahy jsou v protokolu firmy |
| Vstupy | SQL jen s parametry, omezení i v databázi, tělo požadavku do 2 MB |
| Prohlížeč | Content-Security-Policy bez cizích zdrojů, HSTS, zákaz vložení do rámu |
| Volání ven | Server volá jen známé push služby (ochrana proti SSRF). Žádná analytika, mapa i písma jsou z vlastního serveru |
| Ztracené zařízení | Vypnout účet, nebo nastavit nové heslo a zrušit druhé ověření (samotné odhlášení nestačí, uložený klíč by zařízení znovu přihlásil). Zařízení po připojení k internetu smaže údaje o pacientech |

## Co revize našla a co je opravené

- Řidič dostával do zařízení jména, poznámky a pohyblivost pacientů svých kolegů. Teď vidí jen čas, trasu a řidiče.
- Dispečink zůstával přihlášený 30 dní, teď 12 hodin.
- Přihlašování šlo použít k zahlcení serveru.
- Server šel spustit s prázdným heslem správce.
- Nešlo zjistit, kdo si údaje prohlížel, a heslo bylo jedinou ochranou účtu. Obojí je doplněné.
- Údaje se nikdy nemazaly. Teď jde nastavit lhůty `KEEP_POSITIONS_DAYS` a `KEEP_PATIENTS_DAYS`.

## Známá rizika

- **Data v zařízení řidiče nejsou šifrovaná aplikací.** Zařízení musí mít zámek a šifrování systému. Odhlášení na dálku se projeví, až když se zařízení připojí a aplikace je otevřená. Neodeslané záznamy jízd (čas, místo, tachometr) v něm zůstanou do přihlášení téhož řidiče.
- Protokol zaznamenává zobrazení celého dne, ne pohled na konkrétní řádek. Opakované zobrazení téhož zapisuje jednou za hodinu a po každé změně převozu v tom dni. Kdo má přístup k databázi, může ho změnit.
- Klíče pro jednorázové kódy jsou v databázi nešifrované. Zálohy z Coolify do S3 také nejsou šifrované, obsahují údaje pacientů a přístup k úložišti proto musí být stejně omezený jako k databázi.
- Vyexportované CSV už aplikace nehlídá. V protokolu je, kdo a kdy ho stáhl, smazat ho musí on.
- Lhůta `KEEP_PATIENTS_DAYS` platí pro živou databázi. Ze záloh údaje zmizí, až se přepíší (30 kopií = 30 dní).
- **Každý dispečer je i správce** (zakládá účty, mění hesla, ruší druhé ověření ostatním).
- Kdo zná přihlašovací jméno, může účet opakovaně na 15 minut zablokovat přihlášení heslem. Přístupový klíč funguje dál.
- Závislost `crypto-bigint` 0.5 (podepisování oznámení, z knihovny `web-push`) má hlášenou slabinu v časování [RUSTSEC-2026-0387](https://rustsec.org/advisories/RUSTSEC-2026-0387), oprava čeká na `web-push`. V ohrožení by byl nanejvýš klíč k oznámením, ne údaje pacientů. Knihovna `chrono` už není udržovaná (RUSTSEC-2026-0543). `npm audit` hlásí 4 středně závažné nálezy jen v nástrojích pro sestavení, v aplikaci samotné žádný.

## Jaké údaje se zpracovávají

| Údaj | Proč | Kde |
|---|---|---|
| Číslo pojištěnce (rodné číslo) | Vyúčtování s pojišťovnou | Jen server a dispečink, řidič ho nedostane |
| Pacient: ID, jméno, telefon, pojišťovna, adresy, pohyblivost, kyslík, poznámka | Provedení převozu | Server, zařízení přiděleného řidiče (7 dní zpět a dopředu) |
| Řidič: jméno, směny, stav tachometru | Kniha jízd | Server, zařízení |
| Poloha vozidla | Řízení převozů | Server, **jen během směny**. Mimo směnu zůstává v zařízení |

Třetím stranám jde jen toto:
- **Apple, Google, Mozilla, Microsoft:** obecný text oznámení („Nový převoz“) bez údajů o pacientovi.
- **Cloudflare,** když doména vede přes její proxy nebo tunel: rozšifruje veškerý provoz včetně údajů o pacientech. Je pak zpracovatelem a patří do smluv, nebo proxy vypnout.
- **Zvolená navigace:** souřadnice cíle, a to až po klepnutí na Navigovat. U převozu z domova jde o polohu bydliště.

## Co zbývá provozovateli

Při víc firmách je každá firma správcem svých údajů a provozovatel jejich zpracovatelem: s každou musí mít smlouvu podle čl. 28. Kdo spravuje server nebo databázi, technicky vidí data všech, a obnovou hesla dispečera se provozovatel může do firmy dostat (firma to uvidí v protokolu). Lhůty `KEEP_*_DAYS` a zálohy jsou společné pro všechny firmy.

1. **Právní základ a záznamy o činnostech** (čl. 6, 9 a 30).
2. **Posouzení vlivu, DPIA** (čl. 35) a posouzení, zda je nutný pověřenec: jde o zdravotní údaje a sledování polohy.
3. **Lhůty uchování.** Určit je podle předpisů pro zdravotnickou dokumentaci, účetnictví a pojišťovny, pak nastavit `KEEP_*_DAYS` i pro protokol. Dokud nejsou nastavené, nemaže se nic. Mazání je nevratné a nevztahuje se na zálohy.
4. **Informovat pacienty a řidiče** (čl. 13 a 14), řidiče zvlášť o sledování polohy ve směně.
5. **Smlouva o zpracování** s poskytovatelem serveru (čl. 28).
6. **Žádosti o výpis, opravu a výmaz.** Opravu umí dispečink, výpis a výmaz jednoho pacienta se zatím dělá ručně v databázi.
7. **Pravidelně kontrolovat protokol, zavést šifrované zálohy, šifrovaný disk serveru** a postup pro hlášení úniku do 72 hodin (čl. 33).

## Nahlášení chyby

Bezpečnostní chybu prosím nezveřejňujte v issue, použijte *Security → Report a vulnerability* na GitHubu.
