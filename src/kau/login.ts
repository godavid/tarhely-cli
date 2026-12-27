// KAÜ (Ügyfélkapu+) belépés Playwrighttal.
//
// Minden hatósági felület ugyanezen a flow-n megy be, csak a cél-URL más. A
// lépéssor élesben, napi futásban bevált; a szándékos várakozások a portál lassan
// renderelődő választólapját és a TOTP-ablak lejáratát kezelik.
//
// INVARIANT: kitöltött belépőmezőről soha nincs képernyőkép vagy aria-snapshot, mert
// a mezők értéke bekerülne az artefaktumba. Egyetlen kivétel a titkok begépelése előtti
// hiba: azt `capturable = true` jelöli (a KAÜ-választó és a KAÜ-gomb lépése), a képet a
// `withSession` készíti (src/session.ts). Lásd AGENTS.md, Invariánsok, „Diagnosztika”.

import type { Page } from "playwright";

import { loginFailedError, portalChangedError, TarhelyError } from "../errors.js";
import { isDecodableTotpSeed, secondsLeftInWindow, totpCode } from "./totp.js";

export interface LoginOptions {
  readonly targetUrl: string;
  readonly username: string;
  readonly password: string;
  readonly totpSeed: string;
}

export type StepFn = (name: string, ok: boolean, detail?: string | null) => void;

const KAU_BUTTON_LABEL = "Ügyfélkapu+ hitelesítő alkalmazással";
// A belépőűrlapig vezető út összesen ennyiszer indulhat.
const LOGIN_FORM_ATTEMPTS = 3;
const LOGIN_FORM_RETRY_PAUSE_MS = 5_000;
// Ennyi eltelt idő után új kísérlet nem indul.
const LOGIN_FORM_RETRY_BUDGET_MS = 90_000;
// A Playwright hívásnaplója színezett; a vezérlőkaraktert nem literálként írjuk.
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[\\d+m`, "g");

async function acceptCookies(page: Page): Promise<void> {
  for (const label of ["Megértettem", "Elfogadom", "Rendben"]) {
    const button = page.getByRole("button", { name: label });
    const found = await button
      .count()
      .then((count) => count > 0)
      .catch(() => false);
    if (found) {
      await button
        .first()
        .click({ timeout: 5000 })
        .catch(() => {});
      return;
    }
  }
}

// Némely hatósági felület nem közvetlenül a KAÜ-választóra visz: a saját landing
// oldalán előbb a „Bejelentkezés" gombra kell kattintani. A tárhely közvetlenül a
// választót adja. A guard csak akkor lép, ha a gomb rövid várakozás után sincs
// jelen: a várakozás nélküli pillanatkép a lassan renderelődő választólapon
// tévesen a landing-ágra vinne.
async function advanceToKauSelection(page: Page, step: StepFn): Promise<void> {
  const kauReady = await page
    .getByRole("button", { name: KAU_BUTTON_LABEL })
    .first()
    .waitFor({ state: "attached", timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (kauReady) {
    return;
  }

  const loginButton = page.getByRole("button", { name: /^Bejelentkezés( az oldalra)?$/ });
  const hasLogin = await loginButton
    .count()
    .then((count) => count > 0)
    .catch(() => false);
  if (hasLogin) {
    await loginButton.click({ timeout: 15_000 });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(3000);
    step("kau-valaszto", true, "Bejelentkezés → KAÜ-választó");
  }
}

// A célfelület (tárhely) egy köztes lapon át irányít a KAÜ-ra: a `goto` már a
// köztes lapon visszatér, a KAÜ-lap szkriptje pedig csak a saját `load`
// eseményére köti be a lenyíló kezelőjét. Ha előbb kattintunk, a lenyíló csukva
// marad, és a gomb a csukott tartalom alatt „intercepts pointer events"-szel
// elérhetetlen. Ezért előbb a KAÜ-lap teljes betöltését várjuk meg.
async function waitForKauPage(page: Page): Promise<void> {
  await page
    .waitForURL((url) => url.hostname.endsWith("kau.gov.hu"), {
      waitUntil: "load",
      timeout: 30_000
    })
    .catch(() => {});
}

// A KAÜ időnként üres lapot vagy hibaoldalt (503) ad. A hiányzó választót itt mondjuk
// ki, különben a lenyíló hiánya sikernek látszik.
async function requireKauSelection(page: Page): Promise<void> {
  try {
    await page
      .getByRole("button", { name: KAU_BUTTON_LABEL })
      .first()
      .waitFor({ state: "attached", timeout: 10_000 });
  } catch {
    throw beforeSecrets(
      portalChangedError(
        "a KAÜ-választó nem töltött be (üres lap vagy hibaoldal)",
        "Próbáld újra később. Issue-t csak tartós hibánál nyiss, postafiók- és cégnév, törzsszám, érkeztetési szám nélkül."
      )
    );
  }
}

// Itt még semmilyen titok nincs a lapon, a képernyőkép veszélytelen és hasznos.
// INVARIANT: capturable csak a #name kitöltése előtti hiba lehet; a fill után dobott hiba
// soha nem capturable. Lásd AGENTS.md, Invariánsok, „Diagnosztika”.
function beforeSecrets(failure: TarhelyError): TarhelyError {
  failure.capturable = true;
  return failure;
}

// A lenyíló nyitását az `aria-expanded` állapotán ellenőrizzük, nem időzítésen.
async function openKauDropdown(page: Page): Promise<boolean> {
  const dropdown = page.locator("#dropdown-control-id");
  const hasDropdown = await dropdown
    .count()
    .then((count) => count > 0)
    .catch(() => false);
  if (!hasDropdown) {
    return true;
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await dropdown.getAttribute("aria-expanded").catch(() => null)) !== "true") {
      await dropdown.click({ timeout: 10_000 });
    }
    const opened = await page
      .waitForFunction(
        () =>
          document.getElementById("dropdown-control-id")?.getAttribute("aria-expanded") === "true",
        null,
        { timeout: 4_000 }
      )
      .then(() => true)
      .catch(() => false);
    if (opened) {
      return true;
    }
  }
  return false;
}

// Végső tartalék, ha a lenyíló a betöltés után sem nyílik ki: a gomb inline
// `onclick`-je egy formot submittel, a click esemény közvetlen kiváltása ezt
// akkor is elindítja, ha a gombot egy réteg fedi. Lépésként naplózzuk, hogy a
// futásnaplóból látsszon, ha a portál ismét másképp viselkedik.
async function clickKauButton(page: Page, step: StepFn): Promise<void> {
  const button = page.getByRole("button", { name: KAU_BUTTON_LABEL });
  try {
    await button.click({ timeout: 8_000 });
    return;
  } catch (error) {
    step("kau-gomb", true, `közvetlen kattintás nem ment (${message(error)}), esemény-kiváltás`);
  }
  await button.dispatchEvent("click", undefined, { timeout: 5_000 });
}

/**
 * Kitölt egy mezőt úgy, hogy a Playwright hibaüzenete (benne a `fill("<érték>")`
 * hívásnaplóval) soha ne jusson ki: a jelszó, a felhasználónév és a TOTP-kód nem
 * kerülhet hibaüzenetbe, naplóba vagy `--json` kimenetbe. A hiba fix szövegű.
 */
export async function fillSecret(page: Page, selector: string, value: string): Promise<void> {
  try {
    await page.fill(selector, value);
  } catch {
    throw portalChangedError(`a(z) ${selector} mező nem tölthető ki`);
  }
}

async function isVisible(page: Page, selector: string): Promise<boolean> {
  return page
    .locator(selector)
    .first()
    .isVisible()
    .catch(() => false);
}

// Az út a célfelülettől a belépőűrlapig. Titok itt még nem kerül a lapra.
async function openLoginForm(page: Page, targetUrl: string, step: StepFn): Promise<void> {
  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(3000);
  await acceptCookies(page);
  step("open-target", true, targetUrl);

  await advanceToKauSelection(page, step);

  await waitForKauPage(page);
  await requireKauSelection(page);
  const opened = await openKauDropdown(page);
  step("kau-lenyilo", opened, opened ? null : "nem nyílt ki, tartalék út");

  try {
    await clickKauButton(page, step);
    await page.waitForSelector("#name", { timeout: 30_000 });
  } catch (error) {
    throw beforeSecrets(
      portalChangedError(`nem található az „${KAU_BUTTON_LABEL}" belépési út (${message(error)})`)
    );
  }
}

// Csak a belépőűrlapig vezető út ismételhető: eddig sem felhasználónév, sem jelszó, sem
// kód nem ment ki. Kitöltés után nincs ismétlés, mert az ismételt belépés zárolhatja a fiókot.
async function openLoginFormWithRetry(page: Page, targetUrl: string, step: StepFn): Promise<void> {
  const startedAt = Date.now();
  for (let attempt = 1; ; attempt += 1) {
    try {
      await openLoginForm(page, targetUrl, step);
      return;
    } catch (error) {
      if (attempt >= LOGIN_FORM_ATTEMPTS) {
        throw error;
      }
      // Ha a keret a szünettel együtt biztosan lejár, nincs mire várni.
      if (Date.now() - startedAt + LOGIN_FORM_RETRY_PAUSE_MS > LOGIN_FORM_RETRY_BUDGET_MS) {
        throw error;
      }
      await page.waitForTimeout(LOGIN_FORM_RETRY_PAUSE_MS).catch(() => {});
      // A korlátot a szünet UTÁN nézzük: a szünet alatt is lejárhat.
      if (Date.now() - startedAt > LOGIN_FORM_RETRY_BUDGET_MS) {
        throw error;
      }
      step(
        "kau-ujraproba",
        false,
        `${attempt}. kísérlet: ${message(error)} (${pageLocation(page)})`
      );
    }
  }
}

/**
 * Belép a KAÜ-n, és a megadott hatósági felületen hagyja a böngészőt.
 *
 * Hibáknál megkülönbözteti a rossz belépőt (a form ugyanott marad) a portál
 * változásától (a várt elem sehol), mert a felhasználónak más a teendője. A
 * továbbdobott hiba szövegében nincs Playwright-hívásnapló és URL-lekérdezés.
 */
export async function loginToKau(page: Page, options: LoginOptions, step: StepFn): Promise<void> {
  try {
    await runLogin(page, options, step);
  } catch (error) {
    throw error instanceof TarhelyError ? error : new Error(message(error));
  }
}

async function runLogin(page: Page, options: LoginOptions, step: StepFn): Promise<void> {
  const { targetUrl, username, password, totpSeed } = options;

  // A portál megszólítása előtt: egy hibás seed ne hagyjon félbehagyott belépést.
  if (!isDecodableTotpSeed(totpSeed)) {
    throw loginFailedError("a TOTP-seed nem érvényes base32 kulcs");
  }

  await openLoginFormWithRetry(page, targetUrl, step);
  await page.waitForTimeout(1200);
  step("kau-form", true);

  await fillSecret(page, "#name", username);
  await fillSecret(page, "#password", password);
  await page.getByRole("button", { name: "Bejelentkezés" }).click();
  try {
    await page.waitForSelector("#identifier", { timeout: 30_000 });
  } catch {
    if (await isVisible(page, "#password")) {
      throw loginFailedError("a portál nem fogadta el a felhasználónevet vagy a jelszót");
    }
    throw portalChangedError("a jelszó után nem jelent meg a hitelesítő kód mezője");
  }
  await page.waitForTimeout(1200);
  step("password-accepted", true);

  // Ne küldjünk olyan kódot, ami küldés közben jár le.
  const remaining = secondsLeftInWindow(Date.now() / 1000);
  if (remaining < 8) {
    await page.waitForTimeout((remaining + 1) * 1000);
  }
  await fillSecret(page, "#identifier", totpCode(totpSeed, Date.now() / 1000));
  await page.getByRole("button", { name: "Bejelentkezés" }).click();
  await page.waitForLoadState("domcontentloaded");

  // A KAÜ a SAML-választ egy köztes `/proxy/saml/response` lapon át küldi
  // vissza a célfelületnek; ez helyben lassabb lehet, mint a fix várakozás.
  const targetHost = new URL(targetUrl).host;
  await page
    .waitForURL((url) => url.host.includes(targetHost), { timeout: 45_000 })
    .catch(() => {});
  await page.waitForTimeout(2000);
  // A hostot nézzük, nem a teljes címet: a lekérdezés is hordozhatja a célfelület címét.
  if (!hostOf(page).includes(targetHost)) {
    if (await isVisible(page, "#identifier")) {
      throw loginFailedError(
        "a portál nem fogadta el a hitelesítő kódot (rossz TOTP-seed vagy pontatlan óra)"
      );
    }
    throw loginFailedError(`a belépés után nem a célfelületen vagyunk (${pageLocation(page)})`);
  }
  step("logged-in", true, pageLocation(page));
}

function hostOf(page: Page): string {
  try {
    return new URL(page.url()).host;
  } catch {
    return "";
  }
}

// A lekérdezési paraméterek nélkül: a KAÜ-cím a SAML-kérést is hordozhatja.
function pageLocation(page: Page): string {
  try {
    const { host, pathname } = new URL(page.url());
    return `${host}${pathname}`;
  } catch {
    return "ismeretlen lap";
  }
}

// A Playwright hívásnaplójából az első sor mellé az OKOT is kiemeljük
// („intercepts pointer events", „element is inert"…): ez különbözteti meg a portál
// átalakulását a hálózati lassúságtól.
function message(error: unknown): string {
  if (!(error instanceof Error)) {
    return withoutQueries(String(error));
  }
  const lines = error.message
    .replace(ANSI_ESCAPE, "")
    .split("\n")
    .map((line) => line.trim());
  const first = lines[0] ?? error.message;
  const reason = lines.find((line) =>
    /intercepts pointer events|is inert|not visible|not enabled|not attached|hidden/.test(line)
  );
  return withoutQueries(
    reason && reason !== first ? `${first} ${reason.replace(/^-\s*/, "")}` : first
  );
}

function withoutQueries(text: string): string {
  return text
    .replace(/(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/g, "$1")
    .replace(/\?[^\s"'<>]*=[^\s"'<>]*/g, "");
}
