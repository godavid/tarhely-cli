// A belépő (felhasználónév, jelszó, TOTP-seed) tárolása.
//
// Az egyetlen tartós hely az operációs rendszer kulcstartója (macOS Keychain,
// Windows Credential Manager, Linux Secret Service). Az env-felülírás
// szerverekre és CI-ra van: ott a titkot a futtató környezet adja, a gépen nem
// marad. Fájlba a belépő SOHA nem kerül.

import { createRequire } from "node:module";

import { EXIT_CODES, noCredentialsError, TarhelyError } from "../errors.js";
import { invocationPrefix } from "../invocation.js";

export interface Credentials {
  readonly username: string;
  readonly password: string;
  readonly totpSeed: string;
}

export type CredentialSource = "env" | "keyring";

export interface KeyringAdapter {
  get(): string | null;
  set(value: string): void;
  delete(): boolean;
}

export interface CredentialStore {
  /** A belépő, vagy null, ha sehol nincs. Hiányos env → hiba, nem csendes átesés. */
  load(): Credentials | null;
  /** Mint a `load`, de hiánynál a 2-es kilépési kódú hibát dobja. */
  require(): Credentials;
  save(credentials: Credentials): void;
  clear(): boolean;
  /** Honnan jönne a belépő a jelen környezetben. */
  source(): CredentialSource;
}

export const ENV_KEYS = {
  username: "TARHELY_USERNAME",
  password: "TARHELY_PASSWORD",
  totpSeed: "TARHELY_TOTP_SEED"
} as const;

const KEYRING_SERVICE = "tarhely-cli";
const KEYRING_ACCOUNT = "default";

function invalidKeyringCredentials(): TarhelyError {
  return new TarhelyError(EXIT_CODES.unknown, "A kulcstartóban tárolt belépő formátuma hibás.");
}

export function createCredentialStore(
  env: NodeJS.ProcessEnv = process.env,
  keyring: KeyringAdapter = createSystemKeyring()
): CredentialStore {
  function fromEnv(): Credentials | null {
    const username = env[ENV_KEYS.username];
    const password = env[ENV_KEYS.password];
    const totpSeed = env[ENV_KEYS.totpSeed];
    const present = [username, password, totpSeed].filter((value) => value && value !== "");
    if (present.length === 0) {
      return null;
    }
    if (present.length !== 3) {
      throw new TarhelyError(
        EXIT_CODES.noCredentials,
        "Hiányos env-belépő: a három változó együtt kell.",
        `Add meg mindhármat (${Object.values(ENV_KEYS).join(", ")}), vagy töröld őket, és használd a kulcstartót (${invocationPrefix()} init).`
      );
    }
    return {
      username: username as string,
      password: password as string,
      totpSeed: totpSeed as string
    };
  }

  function fromKeyring(): Credentials | null {
    const raw = keyring.get();
    if (raw === null || raw === "") {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw invalidKeyringCredentials();
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw invalidKeyringCredentials();
    }
    const {
      username = "",
      password = "",
      totpSeed = ""
    } = parsed as Partial<Record<keyof Credentials, unknown>>;
    if (
      typeof username !== "string" ||
      typeof password !== "string" ||
      typeof totpSeed !== "string"
    ) {
      throw invalidKeyringCredentials();
    }
    if (!username || !password || !totpSeed) {
      return null;
    }
    return { username, password, totpSeed };
  }

  const store: CredentialStore = {
    load() {
      return fromEnv() ?? fromKeyring();
    },
    require() {
      const credentials = store.load();
      if (credentials === null) {
        throw noCredentialsError();
      }
      return credentials;
    },
    save(credentials) {
      keyring.set(JSON.stringify(credentials));
    },
    clear() {
      return keyring.delete();
    },
    source() {
      return fromEnv() !== null ? "env" : "keyring";
    }
  };
  return store;
}

// A natív modult lustán töltjük: a `--help` és a tesztek ne függjenek tőle, és
// a hiányzó kulcstartó-háttér (pl. csupasz Linux) érthető üzenettel bukjon.
export function createSystemKeyring(
  load: () => ReturnType<typeof requireKeyring> = requireKeyring
): KeyringAdapter {
  type Entry = {
    getPassword(): string | null;
    setPassword(value: string): void;
    deletePassword(): boolean;
  };
  let entry: Entry | null = null;

  function open(): Entry {
    if (entry === null) {
      let mod: { Entry: new (service: string, account: string) => Entry };
      try {
        mod = load();
      } catch (error) {
        throw new TarhelyError(
          EXIT_CODES.unknown,
          `Nem érhető el az operációs rendszer kulcstartója: ${error instanceof Error ? error.message : String(error)}`,
          `Linuxon telepíts Secret Service hátteret (gnome-keyring vagy KWallet), vagy add meg a belépőt env-ben: ${Object.values(ENV_KEYS).join(", ")}.`
        );
      }
      entry = new mod.Entry(KEYRING_SERVICE, KEYRING_ACCOUNT);
    }
    return entry;
  }

  // A könyvtár a hiányzó bejegyzésre `null`-t (get) és `false`-t (delete) ad, minden
  // más hibára (zárolt vagy megtagadott kulcstartó, többértelmű bejegyzés) dob. Ez utóbbi
  // nem lehet „nincs belépő": a forget hamisan 0-t adna, és a titok a kulcstartóban maradna.
  function failure(action: string, error: unknown): TarhelyError {
    if (error instanceof TarhelyError) {
      return error;
    }
    return new TarhelyError(
      EXIT_CODES.unknown,
      `A kulcstartó nem engedte a(z) ${action} műveletet: ${error instanceof Error ? error.message : String(error)}`,
      "Oldd fel vagy engedélyezd a rendszer kulcstartóját (pl. macOS Keychain), majd futtasd újra; a belépő nem vész el."
    );
  }

  return {
    get() {
      try {
        return open().getPassword();
      } catch (error) {
        throw failure("olvasás", error);
      }
    },
    set(value) {
      open().setPassword(value);
    },
    delete() {
      try {
        return open().deletePassword();
      } catch (error) {
        throw failure("törlés", error);
      }
    }
  };
}

function requireKeyring(): {
  Entry: new (
    service: string,
    account: string
  ) => {
    getPassword(): string | null;
    setPassword(value: string): void;
    deletePassword(): boolean;
  };
} {
  // Szinkron betöltés kell (a store API szinkron); a natív csomag CommonJS.
  return createRequire(import.meta.url)("@napi-rs/keyring");
}
