---
name: tarhely-cli
description: Ügyfélkapu+ (KAÜ) belépés és a hivatali tárhely (tarhely.gov.hu) beérkezett leveleinek listázása és letöltése parancssorból, kizárólag olvasó módban. Use when the user mentions tárhely, hivatali kapu, Ügyfélkapu, Ügyfélkapu+, KAÜ, e-ügyintézés, hatósági levél, értesítési tárhely, or wants to download, back up or list official Hungarian government letters. Never ask the user for credentials in chat; the user runs `init` in their own terminal. The npm package is not published yet, so never run or suggest `npx tarhely-cli` or a look-alike package; run the CLI from a source checkout as the skill body explains.
license: MIT
compatibility: Node.js 20.16+ (on 22.x, 22.4+), npx, internet access to kau.gov.hu, idp.gov.hu and tarhely.gov.hu; the first run also downloads Chromium from Playwright's CDN. The user's own Ügyfélkapu+ account with an authenticator app (TOTP).
metadata:
  author: godavid
  version: "0.1"
---

# tarhely-cli

Parancssori eszköz, amely belép a felhasználó Ügyfélkapu+ fiókjával a hivatali
tárhelyre, és letölti a beérkezett leveleket. **Csak olvas**: a portálon semmit nem
küld, nem töröl, nem helyez át. A böngészője csak a `kau.gov.hu`, `idp.gov.hu` és
`tarhely.gov.hu` (és a `kau.gov.hu`, `tarhely.gov.hu` aldomainjei) felé enged kérést
(`src/browser.ts`); a Chromiumot egyszer a Playwright szerveréről tölti le (`init`,
illetve a klón mappájában `pnpm exec playwright install chromium`).

> **Állapot (2026-10-27):** a `tarhely-cli` még nincs kiadva az npm-en, ezért az
> `npx tarhely-cli …` 404-es hibával bukik. Ne keress és ne futtass helyette más,
> hasonló nevű csomagot: az `init` a felhasználó jelszavát és TOTP-seedjét kéri. Ha a
> felhasználó forrásból telepítette ([README](https://github.com/godavid/tarhely-cli#readme),
> „Állapot”), a lenti parancsokban az `npx tarhely-cli` helyére `node <a klón útja>/dist/cli.js`
> kerül; a felhasználónak is így add tovább. Ha nem forrásból telepítette, ajánld fel a
> forrásból telepítést a README szerint. A CLI saját `hint`/`detail` szövegei már a
> ténylegesen futó binárist írják, azokat szó szerint továbbadhatod. Az `init`-et akkor is a
> felhasználó futtassa.

## Aranyszabályok

1. **Belépőt (felhasználónév, jelszó, TOTP-seed) soha ne kérj a chatben, és soha ne
   adj át argumentumban vagy env-ben** a felhasználó kifejezett kérése nélkül. A belépő
   rögzítése a felhasználó dolga, a saját terminálában: `npx tarhely-cli init`.
2. **Első lépésként mindig** `npx tarhely-cli doctor --json`. A kimenet megmondja, mi
   hiányzik (Node, Chromium, belépő, hálózat).
3. `--json`-nal futtass minden parancsot (az `init` kivétel: azt csak a felhasználó
   futtatja, `--json` nélkül). A stdout egyetlen JSON-objektum, a kilépési kód a hiba
   osztályát adja. Kivétel: hibás kapcsolónál, rossz `--since`/`--max` értéknél,
   hiányzó vagy ismeretlen parancsnál nincs JSON, a hiba a stderr-en van (1-es kód); ilyenkor a
   stderr-t olvasd. Ember-olvasható szöveg csak `--json` nélkül, a stderr-en.
4. A letöltött iratok hatósági dokumentumok. **Ne küldd el, ne töltsd fel sehová**, ne
   idézd a tartalmukat külső szolgáltatásnak a felhasználó kérése nélkül.
5. `forget` (belépő törlése) csak a felhasználó kifejezett kérésére.
6. **A `download` előtt mindig kérj jóváhagyást.** A `download` hatósági iratot hoz le, és
   nem ismert, hogy a letöltés átvételnek számít-e, vagy letöltési igazolást indít-e (jogi
   határidő indulhat). Előbb futtasd a `list --json` parancsot, és mutasd meg a felhasználónak
   a kimenetet. A `download` nem tud egyes leveleket kiválasztani: a `--mailbox`, a `--since`
   és a `--max` csak szűkít, és az API sorrendjében hozza le az első új leveleket. Csak akkor
   futtasd, ha a felhasználó jóváhagyta, hogy a szűrőbe eső összes új levél letöltődhet. Ha
   a kért levélen kívül más is letöltődne, ne futtasd, és mondd el a felhasználónak. Tömeges
   letöltést ne indíts a saját kezdeményezésedre, és a `skippedByLimit` miatti újrafuttatás
   előtt is kérj jóváhagyást. A `--max` nem pontos felső korlát: a sikeres letöltéseket számolja,
   ezért egy hibás kibontás után több levél is letöltődhet.

## Parancsok

```bash
npx tarhely-cli doctor --json                       # környezet-ellenőrzés, belépés nélkül
npx tarhely-cli mailboxes --json                    # elérhető postafiókok (személyes, céges)
npx tarhely-cli list --json [--mailbox X] [--since YYYY-MM-DD] [--out ./tarhely]
npx tarhely-cli download --json --out ./tarhely [--mailbox X] [--since YYYY-MM-DD] [--max N] [--no-extract]
npx tarhely-cli forget --json --yes                 # CSAK a felhasználó kérésére
```

- `--mailbox`: `all` (alap), sorszám a `mailboxes` listájából (`1`, `2`), vagy a név egy
  részlete (pl. `példa`). A csak számjegyből álló érték mindig sorszám: a törzsszámot
  (`12345678`) is sorszámnak venné, és 1-es kóddal bukna; ilyenkor a sorszámot add meg.
- `--since`: a `download` csak az ettől a naptól érkezett leveleket tölti le; a `list`
  minden levelet visszaad, a korábbiakat `isNew: false`-szal. Felső határ nincs.
- `--out`: a letöltési mappa (alap: `./tarhely`); itt él az `index.jsonl`, ezért a
  `download` idempotens (ugyanabba a mappába futtatva csak az újakat tölti le).
- A `download` 1-es kóddal megáll, mielőtt belépne, ha az `--out` mappa egy git-munkafán
  belül van, és maga a mappa nincs a `.gitignore`-ban („git-repóban van” üzenet; a
  `tarhely/*` vagy (ponttal nem kezdődő mappánál) `.*` minta nem elég; követett fájlt tartalmazó mappa és git-hiba is
  megállítja), hogy a hatósági
  levelek ne kerülhessenek commitba. Agentként a munkakönyvtárad gyakran egy repó:
  ilyenkor kérdezd meg a felhasználót, hová töltsön (repón kívüli mappa, pl.
  `~/tarhely`), és a `.gitignore`-t kérés nélkül ne írd át.
- A `list` az `--out` mappa (alap: `./tarhely`) `index.jsonl`-jéhez méri az `isNew`
  mezőt, ezért ugyanazt a mappát add meg, mint a `download`-nál. `isNew: false`, ha a
  levél már megvan, ha a `--since` előtt érkezett, vagy ha nincs érkeztetési száma.

## Kilépési kódok

| Kód | Jelentés | Mit tegyél |
| --- | --- | --- |
| 0 | siker | dolgozd fel a JSON-t; ha `skippedByLimit` > 0, a `--max` korlát (alap: 200) miatt maradt letöltetlen levél: az újrafuttatáshoz kérj jóváhagyást (6. aranyszabály) |
| 1 | egyéb hiba (pl. zárolt kulcstartó, hibás sor az `index.jsonl`-ben) | olvasd el az `error` és `hint` mezőt, a `doctor` kulcstartóhibájánál pedig a `belepo` ellenőrzés `detail` mezőjét, és mondd el a felhasználónak |
| 2 | nincs (vagy hiányos) belépő | olvasd el a hibát (`hint`; a `doctor`-nál a `belepo` ellenőrzés `detail`-jét). Hiányos `TARHELY_*` env-nél lásd Hibaelhárítás; egyébként kérd meg a felhasználót: futtassa `npx tarhely-cli init` a saját terminálában, majd folytasd |
| 3 | belépés sikertelen | rossz felhasználónév/jelszó/seed (a nem base32 TOTP-seedet a CLI a portál megszólítása előtt jelzi, a `doctor` is): a felhasználó `init`-tel rögzítse újra; ha a `hint` env-változókat nevez meg, az env megelőzi a kulcstartót, ott kell javítani; NE találgass |
| 4 | a portál megváltozott (ide tartozik az 5000 levélnél hosszabb lista és az összesítés elérése előtt kapott üres lap is); ha az `error` szerint a KAÜ-választó nem töltött be, előbb később futtasd újra, issue csak tartós hibánál | mondd el a felhasználónak a hibát, és javasolj issue-t a `steps[].step` és `ok` mezőkkel. Az `error` szövege és a `steps[].detail` postafiók- és cégnevet, törzsszámot, érkeztetési számot és levélleírást tartalmazhat: ezek csak a felhasználó átnézése és kitakarása után kerülhetnek az issue-ba. Issue-t csak a felhasználó nyisson. `--debug-dir`-t csak a kérésére használj, repón kívüli mappába (pl. `~/tarhely-debug`). A képernyőkép és az `.aria.yaml` a belépés utáni lapot mutatja (feladók, tárgyak, cégnevek): ne töltsd fel, ne csatold sehová, és ne tedd git-repóba. A `--debug-dir` git-munkafán belüli, nem ignorált mappába nem ír. Ha a mappához más is hozzáfér, a macOS hozzáférési listája engedélyt ad, vagy a CLI nem tudja ellenőrizni a jogosultságokat (például Windowson), a `debug:error` lépésben figyelmeztet és kihagyja a mentést. A mappa jogosultságait hagyd változatlanul. A `hint` is a hibaüzenettel javasol issue-t, képet csak kitakarva |
| 5 | részleges letöltés | a `failures` tömb (`{ "eid", "mailbox", "error" }`) mondja, mely levelek buktak; az újrafuttatás újra megpróbálja őket. Felső szintű `error` mező itt nincs. Ha egy `failures[].error` zip-korlátot (2000 bejegyzés, 200 MB kibontva) vagy gyanús, illetve ütköző zip-útvonalat vagy sérült, hamis méretű zip-bejegyzést említ, az újrafuttatás nem segít: kérdezd meg a felhasználót, letöltsd-e `--no-extract`-tal, kibontás nélkül |

## A `download --json` kimenete

```json
{
  "ok": true, "code": 0, "outDir": "/abs/tarhely",
  "downloaded": 2, "failed": 0, "skippedByLimit": 0,
  "mailboxes": [{ "mailbox": "Értesítési tárhely", "total": 14, "fresh": 2, "downloaded": 2, "failed": 0, "quotaPercent": 3.1 }],
  "letters": [{ "eid": "…", "mailbox": "…", "receivedOn": "2026-09-08", "sender": "…", "type": "…", "desc": "…", "dir": "ertesitesi-tarhely/2026-09-08_…_feladasi-igazolas", "file": "…pdf", "extracted": ["kibontva/…"] }],
  "failures": [],
  "steps": [{ "step": "logged-in", "ok": true, "detail": "…", "at": "…" }]
}
```

Minden levél saját mappát kap: `<out>/<postafiók>/<dátum>_<érkeztetési szám>_<leírás>/`
benne az eredeti fájl (a neve a `file` mezőben), zipnél a kibontott tartalom
(`kibontva/`) és egy `meta.json`.

## Tipikus kérések

A `<mappa>` a letöltési mappa: mindig ugyanazt add meg (lásd `--out` fent).

| A felhasználó mondja | Te futtatod |
| --- | --- |
| „Töltsd le a tárhelyem leveleit” | `doctor --json` → `list --json --out <mappa>`, mutasd meg, jóváhagyás után `download --json --out <mappa>` |
| „Jött-e új hatósági levelem?” | `list --json --out <mappa>` és szűrd `isNew: true`-ra |
| „Csak a céges postafiókot” | `mailboxes --json` → `list --json --out <mappa> --mailbox <sorszám>`, mutasd meg, jóváhagyás után `download --json --out <mappa> --mailbox <sorszám>` |
| „Az augusztusiakat” | `list --json --out <mappa> --since 2026-08-01`, mutasd meg, jóváhagyás után `download --json --out <mappa> --since 2026-08-01`. Felső határ nincs: az augusztus 1. óta érkezett összes új levelet letölti. Ha későbbi új levél is van a listán, ne futtasd a `download`-ot, és mondd el a felhasználónak (6. aranyszabály) |
| „Mi van a letöltött levélben?” | olvasd a levél mappájában a `meta.json`-t, majd a `file` mezőben megadott eredeti fájlt (zipnél az `extracted` listában szereplő `kibontva/` alatti fájlokat), helyben |

## Hibaelhárítás

- A `doctor` `chromium: hiányzik` → a klón mappájában `pnpm exec playwright install chromium`
  (az `init` is megteszi). A `doctor` és a hiba a CLI-vel együtt jövő Playwright `cli.js`-ét
  hívó parancsot ír (`node …/playwright/cli.js install chromium`): azt futtasd, ne külön
  `npx playwright`-ot, mert az a legújabb Playwrightot hozza, annak a Chromiumát a CLI nem találja.
- Linuxon a `belepo` sor vagy a hiba: `Nem érhető el az operációs rendszer kulcstartója`
  → Secret Service háttér kell (gnome-keyring, KWallet), vagy a felhasználó dönthet az
  env-változók mellett (`TARHELY_USERNAME`, `TARHELY_PASSWORD`, `TARHELY_TOTP_SEED`) —
  ezt csak ő állítsa be. Ilyenkor az `init` sem segít.
- `Hiányos env-belépő` → a három `TARHELY_*` változó csak együtt érvényes, és az env
  megelőzi a kulcstartót, ezért az `init` ezen nem segít: a felhasználó adja meg
  mindhármat, vagy törölje őket.
- A belépés TOTP-lépése pontatlan rendszeróránál bukik: kérd meg, ellenőrizze a gép óráját.
- `net::ERR_…` hálózati hiba a belépésnél (pl. `ERR_PROXY_CONNECTION_FAILED`,
  `ERR_NAME_NOT_RESOLVED`) → ha a gép csak proxyn át ér ki (vállalati vagy rendszer-proxy), a
  belépés nem működik: a CLI böngészőjének közvetlen kapcsolat kell. Az újrafuttatás és az
  `init` ezen nem segít; a felhasználó dönthet proxy nélküli hálózat mellett. A proxy- és
  hálózati beállításait ne módosítsd helyette. Ha a kapcsolat közvetlen és működik, az
  `ERR_NAME_NOT_RESOLVED` azt is jelentheti, hogy a portál olyan címre irányít át, amelyet a CLI
  nem enged: ezen a hálózat cseréje sem segít, a CLI-t kell módosítani. Az `ERR_CERT_…`
  tanúsítványhiba, nem proxy-korlát.
