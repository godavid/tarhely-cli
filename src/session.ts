// Egy bejelentkezett munkamenet: belépő betöltése, böngésző, KAÜ-belépés,
// API-fejlécek. Minden portálhoz nyúló parancs ezen át megy, így a belépés és a
// takarítás egy helyen van.

import type { Page } from "playwright";
import { launchBrowser } from "./browser.js";
import { EXIT_CODES, TarhelyError, withEnvLoginHint, withNetworkHint } from "./errors.js";
import { loginToKau } from "./kau/login.js";
import type { Reporter } from "./report.js";
import { type CredentialStore, ENV_KEYS } from "./store/credentials.js";
import {
  attachApiListeners,
  type MailboxRef,
  primeApiHeaders,
  type SniffedState,
  TARHELY_URL
} from "./tarhely/api.js";

export interface Session {
  readonly page: Page;
  readonly sniffed: SniffedState;
  readonly mailboxes: readonly MailboxRef[];
}

export interface SessionOptions {
  readonly store: CredentialStore;
  readonly reporter: Reporter;
  readonly headed: boolean;
}

export async function withSession<T>(
  options: SessionOptions,
  work: (session: Session) => Promise<T>
): Promise<T> {
  const credentials = options.store.require();
  const browser = await launchBrowser({ headed: options.headed });
  // INVARIANT: kitöltött belépőmezőről soha nincs képernyőkép vagy aria-snapshot.
  // Capture csak sikeres belépés után, vagy a titkok begépelése előtti,
  // capturable-nek jelölt hibánál (src/kau/login.ts). Lásd AGENTS.md, Invariánsok.
  let loggedIn = false;
  try {
    await loginToKau(
      browser.page,
      { targetUrl: TARHELY_URL, ...credentials },
      options.reporter.step
    );
    loggedIn = true;
    const sniffed = attachApiListeners(browser.page);
    await primeApiHeaders(browser.page, sniffed, options.reporter.step);
    return await work({ page: browser.page, sniffed, mailboxes: sniffed.mailboxes });
  } catch (error) {
    const safeBeforeSecrets = error instanceof TarhelyError && error.capturable;
    if (loggedIn || safeBeforeSecrets) {
      await options.reporter.capture(browser.page, "error");
    }
    throw withEnvHint(loggedIn ? error : withNetworkHint(error), options.store);
  } finally {
    await browser.close();
  }
}

// A belépési hiba alapértelmezett tanácsa az `init` (kulcstartó). Env-belépőnél az env előbb
// van a kulcstartónál, ezért az `init` nem segít: az env-et kell javítani.
function withEnvHint(error: unknown, store: CredentialStore): unknown {
  if (!(error instanceof TarhelyError) || error.code !== EXIT_CODES.loginFailed) {
    return error;
  }
  let fromEnv = false;
  try {
    fromEnv = store.source() === "env";
  } catch {
    return error;
  }
  if (!fromEnv) {
    return error;
  }
  return withEnvLoginHint(error, Object.values(ENV_KEYS));
}

/** A `--mailbox` értéke: `all`, sorszám (1-től), vagy a név egy részlete. */
export function selectMailboxes(mailboxes: readonly MailboxRef[], selector: string): MailboxRef[] {
  if (selector === "all") {
    return [...mailboxes];
  }
  if (/^\d+$/.test(selector)) {
    const match = mailboxes[Number(selector) - 1];
    return match ? [match] : [];
  }
  const needle = selector.toLowerCase();
  return mailboxes.filter(
    (mailbox) => mailbox.name.toLowerCase().includes(needle) || mailbox.slug.includes(needle)
  );
}
