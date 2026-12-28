# AGENTS.md

Ez a repó a `tarhely-cli` npm-csomag: Ügyfélkapu+ belépés és a hivatali tárhely
leveleinek letöltése, csak olvasó módban.

> **Állapot (2026-10-27):** az npm-csomag még nincs közzétéve (`npm view tarhely-cli`
> → E404), és a név nincs lefoglalva. Amíg ez a bekezdés itt áll, ne futtass és ne
> javasolj `npx tarhely-cli …` vagy `npm install -g tarhely-cli` parancsot: idegen kódot
> futtatna, és az `init` annak adná át a belépőt. Helyben:
> `pnpm install --frozen-lockfile && pnpm build`, majd `node dist/cli.js <parancs>`.
> A CLI saját tanácsai (a `hint` és `detail` szövegek) a ténylegesen futó binárist írják:
> `node <abszolút út>/cli.js …` (a `src/invocation.ts` képzi; `npx tarhely-cli` közzétételig
> sehol nem szerepel, az npx helyi klónt is az `_npx` gyorsítótárból futtat). A Chromium-telepítés
> tanácsa a csomagolt Playwright `cli.js`-ére mutat.
> A közzététel után ezt a bekezdést töröld (a többi helyet lásd: Ha ehhez nyúlsz, npm-kiadás).

## Olvasási sorrend

1. Ez a fájl: szabályok, invariánsok, kódtérkép, csapdák.
2. Használat, CLI-felület, JSON-kimenet, kilépési kódok: `skills/tarhely-cli/SKILL.md`;
   felhasználói leírás: `README.md`.
3. A módosított forrásfájl fejléc-kommentje (ha van) és a tesztje: `test/<fájlnév>.test.ts`,
   kivéve `src/main.ts` → `test/cli.test.ts` és `src/store/index.ts` →
   `test/index-store.test.ts`. Saját teszt nélkül: `src/cli.ts`, `src/errors.ts`,
   `src/prompt.ts` és a `doctor`-on kívüli
   `src/commands/*`. A `test/session.test.ts` a `selectMailboxes`-t, a `withSession`
   diagnosztikai ágát (mikor készül kép) és a belépési hiba tanácsát (env-belépő, hálózati hiba)
   nézi, a többi `withSession`-útvonalat nem; a `src/tarhely/mailbox.ts`-ből a `test/inbox.test.ts` csak az
   egypostafiókos utat járja be.
   Ezeknél a zöld fókuszált futás nem bizonyíték.

Ütközésnél a kód és a teszt a mérvadó; az eltérő doksit ugyanabban a PR-ben javítsd.
Kivétel az Invariánsok: ha a kód lazább náluk, az hiba, és a doksit csak emberi döntés után
igazítsd hozzá. Doksik között használati kérdésben (parancs, kapcsoló, JSON, kilépési kód) a
`SKILL.md`, fejlesztési kérdésben ez a fájl a mérvadó.

## Szabályok

- **Használathoz** (nem fejlesztéshez) a skill szól: `skills/tarhely-cli/SKILL.md`.
  Telepítés: `npx skills add godavid/tarhely-cli`.
- **Belépőt soha ne kérj a chatben** és ne írj fájlba. A felhasználó a saját
  terminálában futtatja az `init`-et (közzétételig `node dist/cli.js init`, lásd Állapot).
- **Élő portál csak a tulajdonos kérésére.** A `mailboxes`, `list`, `download` és `init`
  valódi Ügyfélkapu+-belépést indít a gépen tárolt belépővel (kulcstartó vagy env), vagyis a
  gép tulajdonosának saját hatósági fiókjával. A `download` hatósági iratokat tölt le; a
  letöltés jogi hatása (átvétel, igazolás) nem ismert, ezért a `download` előtt a `list --json`
  kimenetét meg kell mutatni a felhasználónak, és jóváhagyása kell (`SKILL.md`, 6. aranyszabály;
  a `download` nem tud egyes leveleket kiválasztani). Kérés nélküli `download` tilos. Fejlesztés és hibakeresés közben ezeket ne
  futtasd magadtól: az alap a szintetikus teszt (`test/`). Élő próba csak kifejezett kérésre,
  `--max`-szal és repón kívüli `--out` mappával. A `forget` törli a tárolt belépőt: az is csak
  kérésre. A `doctor` és a `--help` belépés nélkül fut, ezek szabadok.
- **Fejlesztéshez**: Node >= 22.12 kell (vite 8, vitest 5; a futásidőhöz >= 20.16 elég; a CI `check`
  jobja Node 22-n fut, a `smoke` job a buildelt CLI-t 22.4.0-n és 20.16.0-n is elindítja), `pnpm install --frozen-lockfile`. Helyben fókuszáltan ellenőrizz:
  `pnpm exec vitest run test/<fájlnév>.test.ts`, `pnpm exec biome check <fájl>`, típushibára
  az editor (LSP) diagnosztikája; a CLI-t `pnpm build` után `node dist/cli.js --help`-pel
  próbáld. A teljes kör a CI-ban fut (lásd Landolás és CI). A forrás `src/`, a tesztek `test/`.
- **Tesztfixture csak szintetikus** (`Példa Kft.`, `12345678`, `000000012026010100000001`);
  valódi név, törzsszám, érkeztetési szám nem kerülhet a repóba.
- **Publikus repó.** Más (privát) projektek neve, útvonala, belső azonosítója nem kerülhet
  ide: se kódba, se doksiba, se commit- vagy PR-szövegbe. Ha a származás számít,
  személytelenül írd („a szerző saját rendszeréből”).

## Invariánsok

- **Hálózat**: a böngésző csak az `ALLOWED_HOSTS` hostjaira mehet: `kau.gov.hu`,
  `*.kau.gov.hu`, `idp.gov.hu`, `tarhely.gov.hu`, `*.tarhely.gov.hu` (`src/browser.ts`):
  a záró réteg a Chromium névfeloldója (`--host-resolver-rules`, `hostResolverRules()`: a
  listán kívüli host `~NOTFOUND`, így worker, Service Worker, WebSocket és átirányítás sem éri
  el; a WebRTC UDP-jét nem ez, hanem a `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`
  zárja). Mellette a `context.route` a kéréseket, a `context.routeWebSocket` a WebSocketet szűri,
  és `serviceWorkers: "block"` tiltja a Service Workert; ezek a Playwright-szűrők nem teljesek: az
  átirányítás célját a `context.route` nem látja, a Service Worker tiltása csak a lapba
  injektált script (1.63.0-ban a prototípus `register` metódusa megkerülte, 1.66.1 azt is
  lefedi, de zárnak nem tekintjük), a munkaszál WebSocketje nem megy a `routeWebSocket`-en.
  Ezekben az esetekben a névfeloldás zár. A `test/browser-live.test.ts` élő Chromiummal,
  loopback szerverekkel próbálja az engedélyezett és tiltott célt, az átirányítást, a dedikált
  workert, a Service Workert, a WebRTC UDP-t, a címmel megadott HTTP-proxyt és a szabály
  illeszkedését; a CI `check` jobja külön lépésben, `REQUIRE_CHROMIUM=1` mellett futtatja.
  A próbához a Chromium mellett `openssl` kell a `PATH`-on (a helyi HTTPS-szerver
  tanúsítványát ez generálja).
  Két ismert korlát: (1) a címmel megadott proxyt a szabály elzárja, tehát proxy mögött a belépés
  nem működik; (2) az engedélyezett WebSocket a Playwright `connectToServer` közvetítésén megy
  (a `bufferedAmount` mindig 0, és a Blob a sorban utána küldött szöveg mögé kerülhet: az
  utóbbit 1.63.0-ban néztük);
  hogy a portál használ-e WebSocketet, nem ismert. Nem ellenőrzött a szabály mellett: a
  DNS-over-HTTPS beállítás, a hiányos tanúsítványlánc AIA-letöltése, a rendszerbeállításból vagy
  PAC-fájlból kapott proxy. Ez nem a teljes `*.gov.hu`, és az `idp.gov.hu` aldomainjei sincsenek
  benne. A listát a `test/browser.test.ts` rögzíti; bővítése emberi döntés. Böngészőn kívül
  csak a `doctor` hálózati próbája (`TARHELY_URL`) és az `init` Chromium-letöltése megy ki.
- **Csak olvasás**: a portál REST-hívásai a `src/tarhely/api.ts`-ben vannak:
  `POST /uzenetek/BEERKEZETT/kereses` (keresés), `GET /uzenet/beerkezett/{eid}`,
  `GET /uzenet/letoltes/beerkezett/{eid}`, `GET /mailbox/details`; a `/mailbox/reload`
  választ csak figyeli. A felületen csak postafiók-váltás és felugró ablak bezárása
  történik (`src/tarhely/mailbox.ts`). Küldés, törlés, áthelyezés, címkézés tilos. Az `apiRequest` az
  `assertReadOnlyEndpoint` engedélylistájával (`READ_ONLY_ENDPOINTS`) kódból elutasítja a
  többit; a `test/api.test.ts` őrzi, a lista bővítése emberi döntés.
- **Diagnosztika**: képernyőkép és aria-snapshot csak a `withSession` hibaágán
  (`src/session.ts`), a `reporter.capture`-rel (`src/report.ts`), `--debug-dir` mellett. Két
  eset ad képet: a titkok előtti, `capturable = true` hiba (`src/kau/login.ts`, a KAÜ-választó
  és a KAÜ-gomb lépése) és a sikeres belépés utáni hiba. A titkok begépelése és a sikeres belépés között
  soha. A belépés utáni kép és `.aria.yaml` a postafiók leveleit mutathatja: a capture előtt
  az `assertOutDirNotCommittable` őrzi a `--debug-dir` mappát (git-munkafán belüli, nem
  ignorált mappába nem ír), az új mappa `0700`, a fájlok `0600` joggal jönnek létre.
  A mentés csak a futtató saját mappájába mehet, ha a csoportnak és másoknak nincs
  jogosultságuk. macOS-en az ACL sem tartalmazhat engedélyező bejegyzést. Ha ez nem
  igazolható, a CLI figyelmeztet és kihagyja a mentést. A mappa jogosultságait
  nem módosítja. A korábbi fájlokat újakkal helyettesíti, így nem örökli a régi ACL-t
  és nem ír szimbolikus linken át (`test/report.test.ts`). Nyilvános issue-ba csak
  kitakarva kerülhet. A
  `test/boundaries.test.ts` azt őrzi, hogy a `screenshot` és az `ariaSnapshot` csak a
  `report.ts`-ben, a `capture`-hívás csak a `session.ts`-ben él.
- **Belépési újrapróba**: csak a belépőűrlapig vezető út ismételhető (üres lap, 503,
  hálózati hiba), összesen legfeljebb 3 lapnyitással, és a 90 másodperces korlát után új
  kísérlet nem indul. Felhasználónév, jelszó vagy kód kitöltése után nincs ismétlés, mert az
  ismételt belépés zárolhatja a fiókot (`src/kau/login.ts`, `test/login.test.ts`).
- **Belépő**: csak a rendszer-kulcstartóban (service `tarhely-cli`, account `default`) vagy
  env-ben (`TARHELY_USERNAME`, `TARHELY_PASSWORD`, `TARHELY_TOTP_SEED`: mind a három vagy
  egyik sem, különben 2-es kód); fájlba vagy parancssori argumentumba soha
  (`src/store/credentials.ts`, `test/credentials.test.ts`).
- **Letöltési mappa**: git-munkafán belüli, nem ignorált `--out` mappába a `download` nem ír,
  1-es kóddal leáll (`src/outdir.ts`, `test/outdir.test.ts`). Akkor is leáll, ha a mappa
  fölötti `.gitignore` vagy az `info/exclude` nem olvasható. A környezet (`GIT_DIR`,
  `GIT_WORK_TREE`) más repót is kijelölhet, ezért a mappa fölötti repót az őr név szerint is
  megkérdezi (`--git-dir`, `--work-tree`), és mindkét válasznak engednie kell. Korlát: a külön git-mappás repót (`git --git-dir=… --work-tree=$HOME`
  dotfiles-alias), ha a környezet nem jelöli ki, a mappából nem lehet észrevenni. Másik repóban futva ezért
  repón kívüli `--out` mappát adj meg (ebben a repóban az alap `tarhely/` ignorált). A
  letöltött mappák `0700`, a fájlok `0600` joggal jönnek létre (`src/tarhely/inbox.ts`,
  `src/store/index.ts`, `src/extract.ts`).
- **Postafiók-elszigetelés**: minden API-hívás `address-id` fejléce egyezik a kért
  postafiókéval; eltérésnél 4-es kód, mert más postafiók iratai jönnének (`apiHeaders`,
  `src/tarhely/api.ts`; `test/api.test.ts`).
- **Zip**: kilépő, abszolút vagy ütköző fájlútvonalnál, 2000-nél több bejegyzésnél, 200 MB fölötti
  kibontott méretnél vagy CRC-eltérő bejegyzésnél a kibontás leáll (`src/extract.ts`). A `test/extract.test.ts` az
  kiírás előtti útvonal- és ütközésvizsgálatot, valamint a 2000-es és a 200 MB-os korlátot őrzi.

## Kódtérkép

A rétegek körmentesek. Az egyedüli gazdák biztonsági határok: ne kerüld meg őket.

| Terület | Feladat | Importálhat | Tilos / egyedüli gazda |
|---|---|---|---|
| `src/cli.ts`, `src/main.ts` | bin-belépés; `parseCli`, `USAGE`, diszpécser | `commands/*`, `report`, `errors`, `store/credentials` | – |
| `src/commands/` | fájlonként egy parancs; kimenet a riporteren át | `session`, `store/credentials`, `tarhely/inbox`, `browser` (`isChromiumInstalled`), `outdir`, `prompt`, `report`, `errors`, `kau/totp`, `tarhely/api` (csak `TARHELY_URL`), `invocation` | `kau/login`, saját böngésző, képernyőkép; `fetch` csak a `doctor` hálózati próbája |
| `src/session.ts` | `withSession`: belépő, böngésző, KAÜ-belépés, API-fejlécek, diagnosztika | `browser`, `kau/login`, `tarhely/api`, `report`, `store/credentials`, `errors` | egyedül hívja a `loginToKau`-t és a `reporter.capture`-t |
| `src/browser.ts` | Chromium, hálózati allowlist | `errors`, `invocation` | egyedül indít böngészőt (`chromium.launch`, `context.route`) |
| `src/kau/` | KAÜ-belépés (`login.ts`), TOTP (`totp.ts`) | `errors`, egymás | `tarhely/`, `session`, `report`, `store/` |
| `src/tarhely/` | portál-API (`api.ts`), postafiók-váltás (`mailbox.ts`), lista és letöltés (`inbox.ts`) | `errors`, `extract`, `store/index`, egymás; `kau/login` és `session` csak típusként | `browser`, `store/credentials`, `report`; lapon belüli `fetch` csak az `api.ts`-ben |
| `src/store/` | belépő (`credentials.ts`), jegyzék (`index.ts`, `<out>/index.jsonl`) | `errors`, `invocation` | a belépőt csak a `credentials.ts` olvassa és írja |
| `src/report.ts` | JSON- és emberi kimenet, `--debug-dir` capture | `errors`, `outdir` (a capture előtti git-őr); `kau/login` csak típusként | JSON-t a stdout-ra csak ez ír |
| `src/errors.ts`, `extract.ts`, `outdir.ts`, `prompt.ts` | kilépési kódok; zip; git-őr; terminál-bekérés | `errors`; az `errors` csak az `invocation`-t | – |
| `src/invocation.ts` | a tanácsokban szereplő parancs-előtag a futó binárisból; Chromium-telepítés parancsa | csak Node-modulok | a `hint`/`detail` szövegekbe `npx tarhely-cli` vagy `npx playwright` nem kerülhet bedrótozva (`test/invocation.test.ts`) |
| `test/` | vitest, szintetikus fixture | `src/*` | valódi portál, belépő, hálózat |

A táblát és a `test/boundaries.test.ts` szabályait együtt kell módosítani. A teszt a forrásszövegen
őrzi a relatív importok tilalmait, valamint azt, hogy a `loginToKau`, a `.capture(`, a
böngészőindítás (`chromium.launch…`, `chromium.connect…`), a `.route(`, a `screenshot`, az
`ariaSnapshot` és a közvetlen `fetch(` csak az egyedüli gazdában fordul elő. Ugyanígy egyedüli
gazdája van a `playwright` értékimportjának (`browser.ts`; máshol csak `import type`), a
`@napi-rs/keyring` importjának és a `process.env` olvasásának (`store/credentials.ts`), a
stdout-írásnak (`report.ts`, és `main.ts` a verzióhoz és a súgóhoz, `JSON.stringify` nélkül) és a
`fetch` értékként továbbadásának (`commands/doctor.ts`). Tiltja a 6., 8. és 9. csapda mintáit is:
string-literál az `evaluate`-nek, `resolve("playwright/cli")`, és `import.meta` a `cli.ts`-ben.
Szöveges ellenőrzés: a véletlen szerződéssértést fogja meg, a szándékos kerülőutat nem.

## Ismert csapdák (a legdrágább elöl)

1. **Képernyőkép vagy aria-snapshot a belépőmezők kitöltése után.** Miért: a jelszó és a
   TOTP-kód bekerül az artefaktumba. Helyette: diagnosztika csak a `withSession`-ön át;
   titok előtt `capturable = true`, egyébként csak sikeres belépés után.
2. **Az `ALLOWED_HOSTS` bővítése (pl. `*.gov.hu`).** Miért: a belépő kijuthatna az
   allowlistről. Helyette: konkrét host, emberi jóváhagyással. A `test/browser.test.ts` őrzi.
3. **REST-hívás az `apiRequest`-en kívül, vagy író végpont (küldés, törlés, áthelyezés).**
   Miért: a csomag ígérete a csak olvasás. Helyette: új hívás csak olvasó végponttal, a
   `src/tarhely/api.ts` `apiCall`/`apiRequest` függvényén át, és az új végpont az engedélylistára
   (`READ_ONLY_ENDPOINTS`) is kerüljön, emberi jóváhagyással.
4. **Valódi név, törzsszám, érkeztetési szám vagy privát projektnév a repóban.** Miért:
   publikus repó. A `.gitleaks.toml` `tarhely-erkeztetesi-szam` szabálya a 13-24 jegyű
   számot fogja meg (a nevet és a törzsszámot nem). A történetben egyetlen elfogadott
   találat van (`.gitleaksignore`, e8a5384 README): új találatot ne vegyél fel. Helyette: `Példa Kft.`, `12345678`,
   `000000012026010100000001`.
5. **DOM-os letöltés (kijelölés, toolbar, modál).** Miért: élesben sorra eltört. Helyette: a
   REST API (`downloadLetter`).
6. **String átadása a `page.evaluate`-nek.** Miért: a Playwright kifejezésként értékeli, az
   argumentum elvész. Helyette: valódi függvény (`fetchInPage`).
7. **Kattintás a KAÜ-gombra a KAÜ-lap `load` eseménye előtt, vagy fix várakozás.** Miért: a
   lenyíló nem köt be („intercepts pointer events”). Helyette: `waitForKauPage` és az
   `aria-expanded` ellenőrzése (`src/kau/login.ts`).
8. **„Közvetlen futás” ellenőrzés a `src/cli.ts`-ben (`import.meta.url` és `argv[1]`
   összevetése).** Miért: npx/pnpm symlinken a CLI némán semmit nem tesz. Helyette: a
   `cli.ts` mindig futtat, a logika a `main.ts`-ben él. A CI `smoke` jobja linken át is
   elindítja a CLI-t.
9. **`require.resolve("playwright/cli")`.** Miért: a playwright nem exportálja ezt az
   útvonalat. Helyette: `dirname(require.resolve("playwright/package.json"))` + `cli.js`
   (`playwrightCliPath` a `src/invocation.ts`-ben; az `init` és a Chromium-tanács is ezt hívja).
10. **Az `erkezesiDatum` helyi időként olvasása.** Miért: nyári időszámításban két órát
    csúszik, rossz nap kerül a mappanévbe. Helyette: UTC-ben (`apiRow`). A `vitest.config.ts`
    ezért eltolt zónában (`America/New_York`) futtatja a teszteket, így a helyi idős olvasás a
    `test/api.test.ts`-ben elbukik; az egyik eset a zóna 2026-03-08-i óraátállításán megy át.

## Ha ehhez nyúlsz

- **Parancs, kapcsoló, kilépési kód vagy JSON-mező**: `src/main.ts` `USAGE`,
  `skills/tarhely-cli/SKILL.md` és `README.md` ugyanabban a PR-ben.
- **`ALLOWED_HOSTS`**: `test/browser.test.ts`, a host-lista ebben a fájlban, a `README.md`-ben
  és a `SKILL.md`-ben; emberi jóváhagyással.
- **Portálhívás vagy felületi kattintás**: Invariánsok, „Csak olvasás”; új olvasó végpont a
  `READ_ONLY_ENDPOINTS` listába és a `test/api.test.ts` hívás-listájába is kerül.
- **`skills/tarhely-cli/SKILL.md`**: a `main`-ről közvetlenül települ külső agentekhez
  (`npx skills add godavid/tarhely-cli`), ezért csak már működő viselkedést írj bele. A
  frontmatter Agent Skills-érvényes marad (`name: tarhely-cli`, egyezik a mappanévvel).
- **`hint`, `detail` vagy hibaszöveg** (főleg `src/errors.ts`, `src/store/credentials.ts`,
  `src/browser.ts`, `src/commands/doctor.ts`): az agentek szó szerint továbbadják. Titok nem
  kerülhet bele, és nem buzdíthat képernyőkép, `.aria.yaml` vagy levéltartalom nyilvános
  feltöltésére. A `SKILL.md` Kilépési kódok táblája ugyanabban a PR-ben.
- **npm-kiadás** (`npm publish`, csak a tulajdonos kérésére): az első kiadás UTÁN, külön
  PR-ben (miután az `npm view tarhely-cli` már a kiadott verziót mutatja) töröld az „Állapot”
  bekezdést és a rá utaló „közzétételig” megjegyzéseket ebből a fájlból, a
  `README.md`-ből (a magyar és az angol részből) és a `SKILL.md`-ből, a `SKILL.md`
  `description` mezőjének „not published yet” mondatát is.

## Kiadás

A kiadást a tulajdonos indítja (2026-12-12, #24, #8). A közzététel a
`.github/workflows/release.yml`-ből megy: a `build` job (nincs OIDC-jog) lintel, tesztel, épít,
ellenőrzi a csomag tartalmát és `npm pack`-kal tarballt készít; a `publish` job (`npm` GitHub
environment, `id-token: write`) pontosan azt a tarballt publikálja `--provenance`-szel. A
workflow csak olyan tagről fut, amelynek a commitja a `main`-ben van, és amelynek a neve
(`v<verzió>`) egyezik a `package.json` verziójával. A workflow elutasítja a
build-metaadatos (`+…`) verziót, mert az npm levágná, és az előzetes (`-…`) verziót, mert az
npm ahhoz külön dist-taget kér. Tárolt token nincs, kivéve az első kiadást (lásd lent).

Egyszeri beállítás (a tulajdonos, a `godavid/tarhely-cli` repóban és az npm-en):

1. GitHub environment `npm`: csak `v*` tagről indulhat, kötelező jóváhagyó a tulajdonos.
   (Ellenőrzés: Settings → Environments.)
2. Első kiadás: az `npm trust` csak már létező csomagra működik, ezért a `v0.1.0`-t egy
   egyszeri granular npm-token publikálja (írási jog az „All packages” körre, mert a még nem
   létező csomag nem választható ki; lejárat legfeljebb 7 nap; 2FA-megkerülés): tedd az `npm`
   environment `NPM_TOKEN` secretjébe, és a kiadás után töröld a secretet és a tokent az npm-en.
3. A következő kiadás előtt (nem korábban: a trust-beállításnak 2 napon belül sikeres
   publikálással kell bizonyulnia, különben lejár): `npm trust github tarhely-cli --repo
   godavid/tarhely-cli --file release.yml --env npm --allow-publish` (npm >= 11.15, a fiókon
   2FA). Ettől kezdve a kiadások tokent nem használnak. A `package.json` `publishConfig.provenance` miatt a helyi
   `npm publish` provenance-hibával bukik: a workflow a szándékolt út.
   Nem ellenőrzött: az `npm trust` legkisebb verziója (11.15) és a 2 napos határidő az npm
   dokumentációjából származik, a parancs még nem futott. Az első sikeres futása után ezt a
   két mondatot töröld.

Egy kiadás menete:

1. Kiadási PR: a `package.json` `version` mezője. Az „Állapot” bekezdések (a „nincs közzétéve,
   ne futtass `npx tarhely-cli`-t” figyelmeztetés) a `main`-en maradnak, amíg a közzététel nem
   igazolt: a név nincs lefoglalva, és egy idegen csomag megkapná a belépőt. A kiadott csomag
   README-je még az Állapot-bekezdést hordozza; a törlés (lásd „Ha ehhez nyúlsz”, npm-kiadás)
   a következő kiadással kerül a csomagba.
2. Helyi próba (nem publikál): `rm -rf dist && pnpm build && node scripts/check-pack.mjs`; csak
   a `dist`, `skills`, `README.md`, `LICENSE` és a `package.json` kerülhet a csomagba.
3. Tag és GitHub Release a `main` kiadási commitjára: `gh release create v<verzió>
   --generate-notes --target main`. A Release közzététele indítja a `release.yml`-t
   (`workflow_dispatch`-csal ugyanarra a tagre is futtatható); a `publish` job a tulajdonos
   jóváhagyására vár.

## Szótár

- **KAÜ**: Központi Azonosítási Ügynök (`kau.gov.hu`). **Ügyfélkapu+**: KAÜ-belépés
  felhasználónévvel, jelszóval és TOTP-kóddal.
- **tárhely / hivatali kapu**: a `tarhely.gov.hu` postafiók-portál. Az **Értesítési
  tárhely** a személyes postafiók neve a portálon.
- **postafiók** (`MailboxRef`): egy belépővel látható fiók (személyes vagy képviselt cég);
  `slug` a mappaneve, `addressId` a portál `address-id` fejléce.
- **eid**: érkeztetési szám (API: `erkeztetesiSzam`), a levél azonosítója és az
  `index.jsonl` kulcsa.
- **TOTP-seed**: a hitelesítő alkalmazás base32 kulcsa.
- **`kibontva/`**: a zip tartalma a levél mappáján belül.

## Nyelv

Doksi, kódkomment, commitüzenet és PR magyarul; a tesztcímek (`it(...)`) angolul. A
`README.md` végén az angol összefoglaló marad; a `SKILL.md` `description` mezőjében az angol
trigger-szavak maradnak.

## Landolás és CI

- Magyar conventional commit (`type(scope): leírás`), PR a `main`-re, squash merge `(#n)`
  utótaggal. A `main`-re közvetlenül ne pusholj.
- CI (`.github/workflows/ci.yml`, `check` job, minden PR-en és a `main`-re pusholáskor):
  `pnpm install --frozen-lockfile` → `pnpm lint` → `pnpm typecheck` → `pnpm test` →
  Chromium telepítése és az élő böngésző-próba (`test/browser-live.test.ts`) → `pnpm build` →
  `node scripts/check-pack.mjs` (a csomag tartalma) → gitleaks a teljes git-történeten. Titok a történetben is bukást okoz, és
  törlés után is ott marad (publikus repó).
- A `smoke` job a `check` után a buildelt CLI-t Node 22-n, 22.4.0-n és 20.16.0-n futtatja,
  közvetlenül és szimbolikus linken át (`scripts/smoke-cli.sh`): `--version`, `--help`,
  `--no-extract --help`.
- A Markdown formáját és tartalmát semmi nem ellenőrzi: a `biome.jsonc` csak a `src/`, a
  `test/`, a `vitest.config.ts` és a JSON-fájlokat nézi. Titokmintára viszont a gitleaks a Markdownt
  is átvizsgálja a teljes történetben, ezért valódinak tűnő példa-jelszó vagy -seed a doksiba se kerüljön.
