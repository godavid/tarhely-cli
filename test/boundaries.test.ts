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

// Komment csak sor elején vagy szóköz után kezdődhet: így a `"*/*"` (Accept-fejléc) vagy egy
// `https://` nem nyel el kódot. Az átvizsgálás épségét a "sees each owner's call" teszt őrzi.
function stripComments(source: string): string {
  return source.replace(/(^|\s)\/\*[\s\S]*?\*\//g, "$1").replace(/(^|\s)\/\/.*$/gm, "$1");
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
  { what: "chromium.launch", pattern: /\bchromium\s*\.\s*launch\b/, onlyIn: ["browser"] },
  { what: ".route(", pattern: /\.route(WebSocket)?\s*\(/, onlyIn: ["browser"] },
  { what: "screenshot", pattern: /\bscreenshot\b/, onlyIn: ["report"] },
  { what: "ariaSnapshot", pattern: /\bariaSnapshot\b/, onlyIn: ["report"] },
  // A `doctor` hálózati próbája injektált `fetchImpl`-t hív, nem közvetlen `fetch(`-t.
  { what: "fetch(", pattern: /\bfetch\s*\(/, onlyIn: ["tarhely/api"] },
  // Az AGENTS.md Ismert csapdái (6., 8., 9.): mind élesben tört el egyszer.
  {
    what: "string átadása az evaluate-nek",
    pattern: /\.evaluate\s*(<[^()]*>)?\s*\(\s*["'`]/,
    onlyIn: [],
    instead: "valódi függvény (mint a fetchInPage)"
  },
  {
    what: 'require.resolve("playwright/cli")',
    pattern: /require\.resolve\(\s*["'`]playwright\/cli["'`]/,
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
      ["cli", "if (import.meta.url === process.argv[1]) run();", "import.meta a cli.ts-ben"]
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

  it("does not let a `/*` inside a string swallow the code after it", () => {
    const hidden = 'const accept = "*/*";\nawait page.screenshot();\nconst later = "/* x */";\n';
    const mutated = { ...sources, "commands/list": `${sources["commands/list"]}\n${hidden}` };
    expect(violations(mutated).join("\n")).toContain("screenshot");
  });

  it("ignores forbidden words that only appear in comments", () => {
    const mutated = {
      ...sources,
      "tarhely/inbox": `// await fetch(x); chromium.launch\n/* screenshot */\n${sources["tarhely/inbox"]}`
    };
    expect(violations(mutated)).toEqual([]);
  });
});
