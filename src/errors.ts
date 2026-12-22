// Hibaosztályok, amelyekből a CLI kilépési kódja és a felhasználónak szóló
// tanács származik. Az agentek a kódból döntenek, az ember a tanácsból.

import { invocationPrefix } from "./invocation.js";

export const EXIT_CODES = {
  ok: 0,
  unknown: 1,
  noCredentials: 2,
  loginFailed: 3,
  portalChanged: 4,
  partial: 5
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export class TarhelyError extends Error {
  readonly code: ExitCode;
  readonly hint: string | null;
  /**
   * Készülhet-e diagnosztika (képernyőkép) a hiba pillanatában. Alapból nem:
   * a belépési űrlap kitöltött mezői nem kerülhetnek artefaktumba. Csak az a
   * hiba kapcsolja be, amelyik bizonyosan a titkok begépelése ELŐTT keletkezett.
   */
  capturable = false;

  constructor(code: ExitCode, message: string, hint?: string) {
    super(message);
    this.name = "TarhelyError";
    this.code = code;
    this.hint = hint ?? null;
  }
}

export function noCredentialsError(): TarhelyError {
  return new TarhelyError(
    EXIT_CODES.noCredentials,
    "Nincs rögzített Ügyfélkapu+ belépő.",
    `Futtasd a saját termináledben: ${invocationPrefix()} init`
  );
}

export function loginFailedError(detail: string): TarhelyError {
  return new TarhelyError(
    EXIT_CODES.loginFailed,
    `A belépés nem sikerült: ${detail}`,
    `Ellenőrizd a felhasználónevet, a jelszót és a TOTP-seedet (${invocationPrefix()} init újra rögzíti).`
  );
}

/**
 * A belépési hiba tanácsa env-belépőnél: az env előbb van a kulcstartónál, ezért az `init`
 * (kulcstartó) nem segít, az env-et kell javítani.
 */
export function withEnvLoginHint(error: TarhelyError, envKeys: readonly string[]): TarhelyError {
  const replaced = new TarhelyError(
    error.code,
    error.message,
    `A belépő a ${envKeys.join(", ")} env-változókból jön, és az megelőzi a kulcstartót: javítsd az env-et (az ${invocationPrefix()} init csak a kulcstartót írja).`
  );
  replaced.capturable = error.capturable;
  return replaced;
}

export function portalChangedError(detail: string, hint?: string): TarhelyError {
  return new TarhelyError(
    EXIT_CODES.portalChanged,
    `A portál másképp viselkedik, mint amire az eszköz készült: ${detail}`,
    hint ??
      "Nyiss issue-t a hibaüzenettel (postafiók- és cégnév, törzsszám, érkeztetési szám nélkül). Ha --debug-dir <mappa> kapcsolóval képet is készítesz, a mappa repón kívül legyen, és a képernyőképet vagy az .aria.yaml-t csak kitakarva csatold: a belépés utáni lap leveleket mutat."
  );
}

/**
 * A belépés előtti nyers hálózati hiba (`net::ERR_…`) magában nem mond teendőt. A leggyakoribb,
 * kívülről nem látható ok a proxy: a böngésző névfeloldó-szabálya a proxy címét is elzárja
 * (`src/browser.ts`). Névfeloldási hibát az engedélylistán kívüli átirányítás is ad. Más hibát, a
 * tanúsítványhibát (`ERR_CERT_…`) is, változatlanul ad vissza: annak nem a kapcsolat az oka.
 */
export function withNetworkHint(error: unknown): unknown {
  if (
    error instanceof TarhelyError ||
    !(error instanceof Error) ||
    !/net::ERR_(?!CERT_)/.test(error.message)
  ) {
    return error;
  }
  return new TarhelyError(
    EXIT_CODES.unknown,
    error.message,
    "Hálózati hiba a belépés közben: ellenőrizd az internetkapcsolatot. Ha a hálózatod csak proxyn át ér ki, a belépés nem működik: a böngészőnek közvetlen kapcsolat kell. Ha a kapcsolat jó, és a hiba ERR_NAME_NOT_RESOLVED, a portál olyan címre is átirányíthatott, amelyet az eszköz nem enged."
  );
}

export function exitCodeOf(error: unknown): ExitCode {
  return error instanceof TarhelyError ? error.code : EXIT_CODES.unknown;
}
