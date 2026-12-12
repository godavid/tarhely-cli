// A CLI saját tanácsaiban szereplő parancsok előtagja: a ténylegesen futó binárisból
// képződik, nem bedrótozott csomagnévből. A kiadatlan (vagy később idegenek kezén lévő)
// `npx tarhely-cli` így sehol nem kerül a kimenetbe, csak ott, ahol tényleg azzal indult.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

/**
 * `node <abszolút út>/cli.js`. Szándékosan nincs `npx tarhely-cli` ág: az npx a helyi
 * klónt és a GitHub-forrást is az `_npx` gyorsítótárból futtatja, a név pedig kiadatlan, így
 * egy ilyen tanács az npm-regisztert, vagyis idegen kódot javasolna. A közzététel után a
 * tulajdonos dönt arról, hogy visszakerül-e (AGENTS.md, npm-kiadás). Ismeretlen belépési
 * fájlnál a klón alapútja.
 */
export function invocationPrefix(argv1: string | undefined = process.argv[1]): string {
  if (argv1 === undefined || argv1 === "") {
    return "node dist/cli.js";
  }
  return `node ${shellQuote(argv1)}`;
}

/** A csomagolt Playwright `cli.js`-ének útja (a `playwright` nem exportálja `playwright/cli`-t). */
export function playwrightCliPath(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("playwright/package.json")), "cli.js");
}

/** A Chromium telepítésének parancsa a CLI-vel együtt jövő Playwrightra mutatva. */
export function chromiumInstallCommand(): string {
  return `node ${shellQuote(playwrightCliPath())} install chromium`;
}
