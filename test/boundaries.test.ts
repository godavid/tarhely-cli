// A Kódtérkép (AGENTS.md) rétegszabályait és az egyedüli gazdákat a forrásszövegen
// őrzi: új import vagy hívás ne kerülhesse meg a withSession/report/browser/api
// rétegeket. Szöveges ellenőrzés, nincs hozzá lint-eszköz; a komment nem számít.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const srcDir = resolve(import.meta.dirname, "../src");

/** `src`-hez viszonyított modulkulcs `.ts` nélkül, pl. `tarhely/api`. */
function readSources(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".ts")) {
        const key = relative(srcDir, full).split("\\").join("/").replace(/\.ts$/, "");
        out[key] = readFileSync(full, "utf8");
      }
    }
  };
  walk(srcDir);
  return out;
}

// A string-, sablon- (egy szint beágyazással) és reguláris literál, valamint a `\x` escape egyben
// illeszkedik és megmarad, így a bennük álló `/*`, `//` vagy idézőjel nem nyit mást. A `/` akkor
// reguláris literál, ha előtte nem állhat osztás. Komment csak sor elején vagy szóköz után
// kezdődik. Az átvizsgálás épségét a "sees each owner's call" teszt őrzi.
const REGEX =
  /(?<=(?:[(,=:[!&|?{};]|=>|\breturn|^)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//
    .source;
const STRING = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/.source;
const NESTED = /`(?:\\.|[^`\\])*`/.source;
const TEMPLATE = `\`(?:\\\\.|\\$\\{(?:${NESTED}|${REGEX}|[^\`}])*\\}|[^\`\\\\])*\``;
const COMMENT = /(?<!\S)(?:\/\*[\s\S]*?\*\/|\/\/.*)/.source;
const KEPT_OR_COMMENT = new RegExp(`(\\\\.|${STRING}|${TEMPLATE}|${REGEX})|${COMMENT}`, "gm");

function stripComments(source: string): string {
  return source.replace(KEPT_OR_COMMENT, (_match, kept: string | undefined) => kept ?? "");
}

interface ImportRef {
  readonly target: string;
  readonly typeOnly: boolean;
  /** Az importált nevek (`*`: névtér- vagy dinamikus import, `default`: alapértelmezett). */
  readonly names: readonly string[];
}

function importedNames(clause: string): string[] {
  const braces = /\{([^}]*)\}/.exec(clause);
  const names = (braces?.[1] ?? "")
    .split(",")
    .map(
      (part) =>
        part
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/)[0] ?? ""
    )
    .filter((name) => name !== "");
  if (/\*/.test(clause)) names.push("*");
  if (braces === null && !/\*/.test(clause)) names.push("default");
  else if (braces !== null && /^\s*(type\s+)?[\w$]+\s*,/.test(clause)) names.push("default");
  return names;
}

function importsOf(key: string, source: string): ImportRef[] {
  const code = stripComments(source);
  const refs: ImportRef[] = [];
  const staticImport = /\b(import|export)\s+(type\s+)?([^;]*?)\bfrom\s*"(\.[^"]*)"/g;
  for (const m of code.matchAll(staticImport)) {
    refs.push({
      target: resolveTarget(key, m[4] ?? ""),
      typeOnly: m[2] !== undefined,
      names: importedNames(m[3] ?? "")
    });
  }
  for (const m of code.matchAll(/\bimport\s*\(\s*"(\.[^"]*)"/g)) {
    refs.push({ target: resolveTarget(key, m[1] ?? ""), typeOnly: false, names: ["*"] });
  }
  return refs;
}

function resolveTarget(key: string, specifier: string): string {
  return posix.join(dirname(key), specifier).replace(/\.js$/, "");
}

interface LayerRule {
  readonly applies: (key: string) => boolean;
  /** Értékként is importálható modulok (pontos kulcs vagy `mappa/*`). */
  readonly allow: readonly string[];
  /** Csak `import type`-pal importálható további modulok. */
  readonly allowTypeOnly?: readonly string[];
  /** Cél modul -> az onnan értékként importálható nevek (a Kódtérkép szűkítései). */
  readonly onlyNames?: Readonly<Record<string, readonly string[]>>;
}

const COMMAND_LAYER = ["commands/*", "report", "errors", "store/credentials"];

// Sorrend: az első illeszkedő szabály dönt.
const LAYER_RULES: readonly LayerRule[] = [
  { applies: (k) => k === "cli", allow: ["main", ...COMMAND_LAYER] },
  { applies: (k) => k === "main", allow: COMMAND_LAYER },
  {
    applies: (k) => k.startsWith("commands/"),
    allow: [
      "session",
      "store/credentials",
      "tarhely/inbox",
      "browser",
      "outdir",
      "prompt",
      "report",
      "errors",
      "kau/totp",
      "tarhely/api",
      "invocation"
    ],
    onlyNames: { browser: ["isChromiumInstalled"], "tarhely/api": ["TARHELY_URL"] }
  },
  {
    applies: (k) => k === "session",
    allow: ["browser", "kau/login", "tarhely/api", "report", "store/credentials", "errors"]
  },
  { applies: (k) => k === "browser", allow: ["errors", "invocation"] },
  { applies: (k) => k.startsWith("kau/"), allow: ["errors", "kau/*"] },
  {
    applies: (k) => k.startsWith("tarhely/"),
    allow: ["errors", "extract", "store/index", "tarhely/*"],
    allowTypeOnly: ["kau/login", "session"]
  },
  { applies: (k) => k.startsWith("store/"), allow: ["errors", "invocation"] },
  { applies: (k) => k === "report", allow: ["errors", "outdir"], allowTypeOnly: ["kau/login"] },
  { applies: (k) => k === "errors", allow: ["invocation"] },
  { applies: (k) => k === "invocation", allow: [] },
  { applies: (k) => ["extract", "outdir", "prompt"].includes(k), allow: ["errors"] }
];

/** Külső csomag egyedüli gazdája: máshol csak `import type`-pal jöhet. */
const PACKAGE_OWNERS = [
  { pattern: /^playwright(-core)?($|\/)/, owner: "browser" },
  { pattern: /^@napi-rs\/keyring($|[-/])/, owner: "store/credentials" }
];

// `import … from "x"`, `import "x"`, `export … from "x"`, `import("x")`, `require("x")`,
// `createRequire(…)("x")`.
const PACKAGE_IMPORT =
  /\b(?:import|export)\s+(type\s+)?(?:[\w$*{}\s,]*?\bfrom\s*)?["']([^."'\n][^"'\n]*)["']|\b(?:import|require|createRequire\s*\([^()]*\))\s*\(\s*["'`]([^."'`\n][^"'`\n]*)["'`]/g;

function packageViolations(key: string, code: string): string[] {
  const found: string[] = [];
  for (const m of code.matchAll(PACKAGE_IMPORT)) {
    const name = m[2] ?? m[3] ?? "";
    for (const rule of PACKAGE_OWNERS) {
      if (rule.pattern.test(name) && m[1] === undefined && key !== rule.owner) {
        found.push(`${key}: a ${name} csomagot csak a ${rule.owner} importálhatja értékként`);
      }
    }
  }
  return found;
}

function matches(pattern: string, target: string): boolean {
  return pattern.endsWith("/*") ? target.startsWith(pattern.slice(0, -1)) : target === pattern;
}

interface CallRule {
  readonly what: string;
  readonly pattern: RegExp;
  /** Azok a modulok, ahol a minta előfordulhat; üres: tiltott minta. */
  readonly onlyIn: readonly string[];
  /** Csak ezekben a modulokban vizsgáljuk; hiányzik: mindegyikben. */
  readonly scope?: readonly string[];
  /** Tiltott mintánál a helyette használandó megoldás. */
  readonly instead?: string;
}

const CALL_RULES: readonly CallRule[] = [
  { what: "loginToKau", pattern: /\bloginToKau\s*\(/, onlyIn: ["session", "kau/login"] },
  { what: ".capture(", pattern: /\.capture\s*\(/, onlyIn: ["session"] },
  // A `launchPersistentContext`, a `launchServer` és a `connectOverCDP` is böngészőindítás.
  { what: "chromium.launch", pattern: /\bchromium\s*\.\s*(launch|connect)/, onlyIn: ["browser"] },
  { what: ".route(", pattern: /\.route(WebSocket)?\s*\(/, onlyIn: ["browser"] },
  { what: "screenshot", pattern: /\bscreenshot\b/, onlyIn: ["report"] },
  { what: "ariaSnapshot", pattern: /\bariaSnapshot\b/, onlyIn: ["report"] },
  // A `doctor` hálózati próbája injektált `fetchImpl`-t hív, nem közvetlen `fetch(`-t.
  { what: "fetch(", pattern: /\bfetch\s*\(/, onlyIn: ["tarhely/api"] },
  // A `fetch` értékként továbbadva (`const get = fetch`): csak a `doctor` alapértéke.
  {
    what: "fetch aliasolása",
    // A `? fetch :` ág is érték, nem objektumkulcs.
    pattern:
      /(?<![\w$.-]|\btypeof\s+)fetch\b(?![\w$-]|\s*[(:])|(?<!\?)\?\s*fetch\s*:|\b(globalThis|window|self)\s*\.\s*fetch\b/,
    onlyIn: ["commands/doctor"]
  },
  // `--json` mellett a stdout egyetlen JSON-objektum, amit a `report.ts` ír; a `main.ts` csak
  // a verziót és a súgót írja ki.
  {
    what: "stdout-írás",
    pattern:
      /\bprocess\s*\.\s*stdout\b|\bconsole\s*\.\s*(log|info|debug|dir|table)\b|\{[^{}]*\bstdout\b[^{}]*\}\s*(=\s*process\b|from\s*["'](node:)?process["'])/,
    onlyIn: ["report", "main"]
  },
  {
    what: "JSON-kimenet a main.ts-ben",
    pattern: /\bJSON\s*\.\s*stringify\b/,
    onlyIn: [],
    scope: ["main"],
    instead: "a riporter (report.ts)"
  },
  // A belépő env-ből csak a `credentials.ts`-en át olvasható.
  {
    what: "process.env",
    pattern:
      /\bprocess\s*\.\s*env\b|\{[^{}]*\benv\b[^{}]*\}\s*(=\s*process\b|from\s*["'](node:)?process["'])/,
    onlyIn: ["store/credentials"]
  },
  // Az AGENTS.md Ismert csapdái (6., 8., 9.) közül a forrásszövegen felismerhető minták.
  {
    what: "string átadása az evaluate-nek",
    // A típusargumentumban zárójel és objektumtípus is állhat (`<() => string>`).
    pattern: /\.evaluate\s*(<(?:[^;{}]|\{[^{}]*\})*?>)?\s*\(\s*["'`]/,
    onlyIn: [],
    instead: "valódi függvény (mint a fetchInPage)"
  },
  {
    what: 'require.resolve("playwright/cli")',
    // Bármely `resolve` (a `createRequire(...)`-é is).
    pattern: /\bresolve\s*\(\s*["'`]playwright\/cli(\.js)?["'`]/,
    onlyIn: [],
    instead: "playwright/package.json mappája + cli.js (playwrightCliPath)"
  },
  {
    what: "import.meta a cli.ts-ben",
    pattern: /\bimport\.meta\b/,
    onlyIn: [],
    scope: ["cli"],
    instead: "a cli.ts mindig futtat, a logika a main.ts-ben él"
  }
];

/** Az összes szabálysértés olvasható szövegként; üres, ha minden rendben. */
function violations(sources: Record<string, string>): string[] {
  const found: string[] = [];
  for (const [key, source] of Object.entries(sources)) {
    const rule = LAYER_RULES.find((r) => r.applies(key));
    if (rule === undefined) {
      found.push(`${key}: nincs rétegszabály (vegyél fel egyet a test/boundaries.test.ts-ben)`);
    } else {
      for (const ref of importsOf(key, source)) {
        const ok =
          rule.allow.some((p) => matches(p, ref.target)) ||
          (ref.typeOnly && (rule.allowTypeOnly ?? []).some((p) => matches(p, ref.target)));
        if (!ok) {
          found.push(`${key} nem importálhatja: ${ref.target}${ref.typeOnly ? " (type)" : ""}`);
          continue;
        }
        const limit = ref.typeOnly ? undefined : rule.onlyNames?.[ref.target];
        const extra = limit === undefined ? [] : ref.names.filter((name) => !limit.includes(name));
        if (extra.length > 0) {
          found.push(
            `${key} a ${ref.target}-ból csak ezt importálhatja: ${limit?.join(", ")} (${extra.join(", ")})`
          );
        }
      }
    }
    const code = stripComments(source);
    found.push(...packageViolations(key, code));
    for (const call of CALL_RULES) {
      const inScope = call.scope?.includes(key) ?? true;
      if (inScope && call.pattern.test(code) && !call.onlyIn.includes(key)) {
        const hint =
          call.onlyIn.length > 0
            ? `csak itt lehet: ${call.onlyIn.join(", ")}`
            : `tilos, helyette: ${call.instead}`;
        found.push(`${key}: ${call.what} ${hint}`);
      }
    }
  }
  return found;
}

describe("module boundaries", () => {
  const sources = readSources();

  it("keeps every src module inside its layer and sole-owner rules", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(15);
    expect(violations(sources)).toEqual([]);
  });

  it("sees each owner's call, so the scanner is not blind", () => {
    for (const call of CALL_RULES.filter((rule) => rule.onlyIn.length > 0)) {
      const seen = call.onlyIn.some((key) => call.pattern.test(stripComments(sources[key] ?? "")));
      expect(seen, `${call.what} nem található a gazdában: ${call.onlyIn.join(", ")}`).toBe(true);
    }
    for (const rule of PACKAGE_OWNERS) {
      const code = stripComments(sources[rule.owner] ?? "");
      expect(packageViolations("masik", code), `${rule.owner}: nincs csomagimport`).not.toEqual([]);
    }
  });

  it("flags a forbidden call added to a module that does not own it", () => {
    const cases: [string, string, string][] = [
      ["session", "await chromium.launch({ headless: true });", "chromium.launch"],
      ["tarhely/inbox", "await loginToKau(page, options, step);", "loginToKau"],
      ["tarhely/inbox", "await reporter.capture(page, 'x');", ".capture("],
      ["commands/list", "await page.screenshot({ path: 'x.png' });", "screenshot"],
      ["kau/login", "await page.locator('body').ariaSnapshot();", "ariaSnapshot"],
      ["session", "await context.route('**/*', () => {});", ".route("],
      ["tarhely/inbox", "await fetch('/x');", "fetch("],
      ["browser", "await fetch('/x');", "fetch("],
      ["tarhely/api", "await page.evaluate('document.title');", "az evaluate-nek"],
      ["tarhely/mailbox", "await page.evaluate<string>(`location.href`);", "az evaluate-nek"],
      ["commands/init", 'require.resolve("playwright/cli");', "require.resolve"],
      ["cli", "if (import.meta.url === process.argv[1]) run();", "import.meta a cli.ts-ben"],
      ["session", "await chromium.launchPersistentContext('x');", "chromium.launch"],
      ["session", "await chromium.connectOverCDP('x');", "chromium.launch"],
      ["commands/list", 'import { chromium } from "playwright";', "a playwright csomagot"],
      ["session", 'import * as pw from "playwright-core";', "a playwright-core csomagot"],
      ["session", 'const pw = await import("playwright");', "a playwright csomagot"],
      ["session", 'const pw = require("playwright");', "a playwright csomagot"],
      ["commands/list", 'import { Entry } from "@napi-rs/keyring";', "a @napi-rs/keyring"],
      ["session", 'createRequire(url)("@napi-rs/keyring");', "a @napi-rs/keyring"],
      ["commands/list", "process.stdout.write(JSON.stringify(rows));", "stdout-írás"],
      ["tarhely/inbox", "console.log(rows);", "stdout-írás"],
      ["commands/list", "const { stdout } = process;", "stdout-írás"],
      ["main", "process.stdout.write(JSON.stringify(rows));", "JSON-kimenet a main.ts-ben"],
      ["commands/doctor", "const seed = process.env.TARHELY_TOTP_SEED;", "process.env"],
      ["session", "const { env } = process;", "process.env"],
      ["session", "const get = fetch;", "fetch aliasolása"],
      ["tarhely/inbox", "const get = globalThis.fetch;", "fetch aliasolása"],
      ["session", "const get = window.fetch;", "fetch aliasolása"],
      ["session", "const get = custom ? fetch : other;", "fetch aliasolása"],
      ["tarhely/mailbox", "await page.evaluate<() => string>('x');", "az evaluate-nek"],
      ["commands/init", "require.resolve ('playwright/cli');", "require.resolve"],
      ["commands/init", "createRequire(url).resolve('playwright/cli');", "require.resolve"]
    ];
    for (const [key, line, what] of cases) {
      const mutated = { ...sources, [key]: `${sources[key]}\n${line}\n` };
      expect(violations(mutated).join("\n"), `${key}: ${line}`).toContain(what);
    }
  });

  it("flags a forbidden import added to a module", () => {
    const cases: [string, string][] = [
      ["tarhely/api", 'import { chromium } from "../browser.js";'],
      ["tarhely/inbox", 'import { createCredentialStore } from "../store/credentials.js";'],
      ["commands/list", 'import { loginToKau } from "../kau/login.js";'],
      ["kau/login", 'import { withSession } from "../session.js";'],
      ["store/index", 'import { redact } from "../report.js";'],
      ["browser", 'import { withSession } from "./session.js";'],
      ["report", 'import { withSession } from "./session.js";'],
      ["tarhely/mailbox", 'import { withSession } from "../session.js";'],
      ["commands/list", 'import { launchBrowser } from "../browser.js";'],
      ["commands/doctor", 'import { apiList } from "../tarhely/api.js";'],
      ["commands/list", 'import * as browser from "../browser.js";']
    ];
    for (const [key, line] of cases) {
      const mutated = { ...sources, [key]: `${line}\n${sources[key]}` };
      expect(violations(mutated), `${key}: ${line}`).not.toEqual([]);
    }
  });

  it("does not let a comment marker inside a literal swallow the code after it", () => {
    const openers = [
      'const accept = "*/*";',
      'const dir = "dir /*";',
      "const dir = 'dir /*';",
      "const dir = `dir /*`;",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a minta maga sablonliterál
      'const nested = `a ${on ? ` /* ${b}` : ""} c`;',
      'const url = "a //b";',
      // Idézőjelet vagy `/*`-t tartalmazó reguláris kifejezés.
      'const quoted = value.replace(/(["\\\\$`])/g, "x"); const dir = `dir /*`;',
      "const slashes = /[/*]+/; const star = /a\\/*b/;"
    ];
    for (const opener of openers) {
      const hidden = `${opener} await page.screenshot();\n/** vége */\n`;
      const mutated = { ...sources, "commands/list": `${sources["commands/list"]}\n${hidden}` };
      expect(violations(mutated).join("\n"), opener).toContain("screenshot");
    }
  });

  it("allows type imports, type positions and names that only appear in text", () => {
    const lines = [
      'import type { Page } from "playwright";',
      'import type { Entry } from "@napi-rs/keyring";',
      "let probe: typeof fetch;",
      'const hint = "javítsd a TARHELY_TOTP_SEED env-változót";'
    ];
    const mutated = {
      ...sources,
      "commands/list": `${lines.join("\n")}\n${sources["commands/list"]}`
    };
    expect(violations(mutated)).toEqual([]);
  });

  it("drops a comment that follows a regular expression with a backtick", () => {
    // A `src/invocation.ts` alakja: fordított idézőjel a `${…}`-ben álló reguláris kifejezésben.
    const line =
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a minta maga sablonliterál
      'const q = `"${value.replace(/(["\\\\$`])/g, "x")}"`;\n/** Lásd `x`. A process.env nem számít. */';
    const mutated = { ...sources, "commands/list": `${sources["commands/list"]}\n${line}\n` };
    expect(violations(mutated)).toEqual([]);
  });

  it("treats a regular expression right after an arrow as one literal", () => {
    const line =
      "const has = (s: string) => /[`]/.test(s);\n/** Lásd `x`. A process.env nem számít. */";
    const mutated = { ...sources, "commands/list": `${sources["commands/list"]}\n${line}\n` };
    expect(violations(mutated)).toEqual([]);
  });

  it("ignores forbidden words that only appear in comments", () => {
    const mutated = {
      ...sources,
      "tarhely/inbox": `// await fetch(x); chromium.launch\n/* screenshot */\n${sources["tarhely/inbox"]}`
    };
    expect(violations(mutated)).toEqual([]);
  });
});
