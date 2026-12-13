// Védelem az ellen, hogy a letöltött levelek egy git-repóba commitolhatók
// legyenek: ha a kimeneti mappa egy munkafán belül van és nincs ignorálva,
// a letöltés el sem indul.

import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { EXIT_CODES, TarhelyError } from "./errors.js";

/** `kind`: a hibaüzenet szövege (letöltési mappa vagy `--debug-dir`). */
export function assertOutDirNotCommittable(
  outDir: string,
  kind: "download" | "debug" = "download"
): void {
  const absolute = resolve(outDir);
  const existing = nearestExistingDir(absolute);
  // A symlinken át megadott útvonalat a git nem követi (128-as kód, „outside repository”
  // vagy „beyond a symbolic link”), ezért a legközelebbi létező szülőt feloldjuk.
  const cwd = realpathSync(existing);
  const real = join(cwd, relative(existing, absolute));
  // Próbafájl a mappán belül: a könyvtárra vonatkozó minta (`/tarhely/`) akkor is
  // illeszkedik, ha a mappa még nem létezik. A név kiterjesztés nélküli, hogy
  // egy `*.jsonl`-szerű fájlminta ne adjon hamis biztonságot.
  const probe = join(real, ".tarhely-cli-probe");
  const check = git(cwd, ["check-ignore", "-q", "--", probe]);
  // 0: ignorálva · 1: commitolható lenne · más: a git nem tudott dönteni
  if (check.status === 0) return;
  const debug = kind === "debug";
  if (check.status !== 1) {
    // Csak akkor mehet át, ha bizonyosan nincs git-munkafa (vagy nincs git a gépen);
    // munkafán belüli vagy ellenőrizhetetlen hiba esetén a letöltés nem indul el.
    const inside = git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    const notRepo = inside.status !== 0 && !/dubious ownership/i.test(inside.stderr);
    if (inside.status === null || notRepo || inside.stdout.trim() === "false") return;
    throw new TarhelyError(
      EXIT_CODES.unknown,
      `Nem tudtam ellenőrizni, hogy ${debug ? "a --debug-dir" : "a letöltési"} mappa (${absolute}) ignorált-e a git-repóban: a letöltés biztonságból nem indul el.`,
      `Adj meg repón kívüli mappát: ${debug ? "--debug-dir" : "--out"} <mappa>`
    );
  }
  throw new TarhelyError(
    EXIT_CODES.unknown,
    debug
      ? `A --debug-dir mappa (${absolute}) egy git-repóban van, és nincs a .gitignore-ban: a képernyőképek és a lap szövege (levelek adatai) commitolhatók lennének.`
      : `A letöltési mappa (${absolute}) egy git-repóban van, és nincs a .gitignore-ban: a levelek commitolhatók lennének.`,
    `Vedd fel a mappát a .gitignore-ba, vagy adj meg repón kívüli mappát: ${debug ? "--debug-dir" : "--out"} <mappa>`
  );
}

function nearestExistingDir(path: string): string {
  let current = path;
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

interface GitResult {
  /** A kilépési kód; null, ha a git nem indítható (nincs a gépen). */
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function git(cwd: string, args: readonly string[]): GitResult {
  try {
    const stdout = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as {
      status?: number | null;
      code?: string;
      stdout?: string;
      stderr?: string;
    };
    // Nincs git a gépen (ENOENT): nincs mibe commitolni.
    if (failure.code === "ENOENT") {
      return { status: null, stdout: "", stderr: "" };
    }
    return {
      status: typeof failure.status === "number" ? failure.status : 128,
      stdout: String(failure.stdout ?? ""),
      stderr: String(failure.stderr ?? "")
    };
  }
}
