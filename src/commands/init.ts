// Első beállítás: belépő bekérése a terminálban, kulcstartóba mentés, Chromium
// telepítése, próba-belépés. A belépőt az ember gépeli be, rejtve; argumentumban
// vagy chatben soha nem utazik.

import { spawnSync } from "node:child_process";

import { isChromiumInstalled } from "../browser.js";
import { EXIT_CODES, TarhelyError } from "../errors.js";
import { chromiumInstallCommand, invocationPrefix, playwrightCliPath } from "../invocation.js";
import { isValidTotpSeed } from "../kau/totp.js";
import { ask, askHidden } from "../prompt.js";
import type { Reporter } from "../report.js";
import { withSession } from "../session.js";
import type { CredentialStore } from "../store/credentials.js";

export interface InitOptions {
  readonly store: CredentialStore;
  readonly reporter: Reporter;
  readonly headed: boolean;
}

export async function runInit(options: InitOptions): Promise<number> {
  const { reporter, store } = options;
  if (reporter.json) {
    return reporter.fail(
      new Error("Az init interaktív parancs, --json nélkül, saját terminálban futtatandó.")
    );
  }

  // Egy kérdésenként nyitott bemenet pipe-on elnyelné a további sorokat, és a belépő
  // rögzítése nélkül, 0-s kóddal zárulna: terminál nélkül az init megáll.
  if (!process.stdin.isTTY) {
    return reporter.fail(
      new Error("Az init interaktív: saját terminálban (TTY) futtasd, pipe-ból vagy fájlból nem.")
    );
  }

  // Az env előbb van a kulcstartónál (store.load), ezért a próba-belépés és minden későbbi
  // futás az env belépőjével menne, nem a most begépeltével. Hiányos env esetén a source() dob.
  try {
    if (store.source() === "env") {
      return reporter.fail(
        new TarhelyError(
          EXIT_CODES.unknown,
          "A TARHELY_USERNAME, TARHELY_PASSWORD és TARHELY_TOTP_SEED env-változók be vannak állítva, és megelőzik a kulcstartót: az init nem a begépelt belépőt próbálná ki.",
          "Futtasd az init-et az env-változók nélkül (pl. env -u TARHELY_USERNAME -u TARHELY_PASSWORD -u TARHELY_TOTP_SEED), vagy javítsd az env-et."
        )
      );
    }
  } catch (error) {
    return reporter.fail(error);
  }

  reporter.info("Ügyfélkapu+ belépő rögzítése a rendszer kulcstartójába.");
  reporter.info("A jelszó és a TOTP-seed gépelés közben nem látszik.\n");

  let username: string;
  let password: string;
  let totpSeed: string;
  try {
    username = await ask("Ügyfélkapu felhasználónév: ");
    password = await askHidden("Jelszó: ");
    totpSeed = await askHidden("TOTP-seed (a hitelesítő alkalmazás kézi beviteli kulcsa): ");
    while (!isValidTotpSeed(totpSeed)) {
      reporter.info(
        "Ez nem érvényes base32 kulcs. A QR-kód melletti betű-szám sorozat kell, szóközök nélkül."
      );
      totpSeed = await askHidden("TOTP-seed: ");
    }
  } catch (error) {
    return reporter.fail(error);
  }
  if (username === "" || password === "") {
    return reporter.fail(new Error("A felhasználónév és a jelszó nem lehet üres."));
  }

  try {
    store.save({ username, password, totpSeed: totpSeed.replace(/[\s-]+/g, "").toUpperCase() });
  } catch (error) {
    return reporter.fail(error);
  }
  reporter.info("\nBelépő elmentve a kulcstartóba (tarhely-cli / default).");

  if (!isChromiumInstalled()) {
    reporter.info("Chromium telepítése a Playwright alá (egyszeri, ~150 MB)…");
    const status = installChromium();
    if (status !== 0) {
      return reporter.fail(
        new Error(`A Chromium telepítése nem sikerült. Futtasd kézzel: ${chromiumInstallCommand()}`)
      );
    }
  }

  reporter.info("Próba-belépés…");
  try {
    const mailboxes = await withSession(
      { store, reporter, headed: options.headed },
      async (session) => session.mailboxes.map((mailbox) => mailbox.name)
    );
    reporter.info("\nSikeres belépés. Elérhető postafiókok:");
    mailboxes.forEach((name, index) => {
      reporter.info(`  ${index + 1}. ${name}`);
    });
    reporter.info(`\nKövetkező lépés: ${invocationPrefix()} download --out ./tarhely`);
    return reporter.finish({ mailboxes });
  } catch (error) {
    reporter.info("A belépő elmentve, de a próba-belépés nem sikerült.");
    return reporter.fail(error);
  }
}

function installChromium(): number {
  const result = spawnSync(process.execPath, [playwrightCliPath(), "install", "chromium"], {
    stdio: "inherit"
  });
  return result.status ?? 1;
}
