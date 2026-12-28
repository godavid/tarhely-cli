// Védelem az ellen, hogy a letöltött levelek egy git-repóba commitolhatók
// legyenek: ha a kimeneti mappa egy munkafán belül van, és maga a mappa nincs
// kizárva, a letöltés el sem indul.

import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmdirSync
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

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
  const real = join(realpathSync(existing), relative(existing, absolute));
  let verdict = askGit(real);
  // Környezetből (GIT_DIR: hook, dotfiles-repó) a git más repóról is válaszolhat. A mappa
  // fölötti repót ezért név szerint is megkérdezzük (a kapcsoló felülírja a változót), és
  // mindkét válasznak „safe”-nek kell lennie.
  const root = repoRootAbove(real);
  if (verdict === "safe" && root !== undefined) {
    verdict = askGit(real, [`--git-dir=${join(root, ".git")}`, `--work-tree=${root}`]);
  }
  if (verdict === "safe") return;
  const debug = kind === "debug";
  if (verdict === "unknown") {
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

/**
 * Magát a mappát kérdezi, nem egy benne lévő próbafájlt: a letöltött fájlok neve és
 * kiterjesztése a portáltól jön, ezért egyetlen próbanév sem képviseli őket (`.*`,
 * `!*.pdf`). Kizárt mappán belülre a git semmilyen `!` mintát nem enged vissza.
 * A mappa ellenőrzés közben létezik (különben a git fájlnak venné), utána eltűnik.
 */
function askGit(dir: string, repo: readonly string[] = []): "safe" | "committable" | "unknown" {
  let created: string | undefined;
  try {
    created = mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tree = git(dir, [...repo, "rev-parse", "--is-inside-work-tree", "--show-prefix"]);
    // Git-válasz nélkül csak az mehet át, ami fölött sehol nincs `.git`. Ha van, a git
    // bármilyen hibája (hiányzik, sérült repó) megállítja a letöltést.
    if (tree.status !== 0) return repoRootAbove(dir) === undefined ? "safe" : "unknown";
    const [inside, prefix] = tree.stdout.split("\n");
    // A `.git` mappán belüli tartalom nem commitolható.
    if (inside === "false") return "safe";
    // A munkafa gyökerét nem lehet kizárni, egy `*` mintánál a git mégis annak jelzi.
    if (inside !== "true" || !prefix) return "committable";
    if (hasUnreadableIgnoreFile(dir, repo)) return "unknown";
    // 0: a mappa kizárt · 1: nem (vagy követett fájl van benne) · más: hiba
    const check = git(dirname(dir), [...repo, "check-ignore", "-q", "--", `./${basename(dir)}`]);
    if (check.status === 0) return "safe";
    return check.status === 1 ? "committable" : "unknown";
  } catch {
    return "unknown";
  } finally {
    if (created !== undefined) removeEmptyDirs(dir, created);
  }
}

/** A most létrehozott, üres mappák törlése a legmélyebbtől felfelé. */
function removeEmptyDirs(deepest: string, first: string): void {
  for (let current = deepest; current.length >= first.length; current = dirname(current)) {
    try {
      rmdirSync(current);
    } catch {
      return;
    }
  }
}

/**
 * Olvashatatlan `.gitignore` vagy `info/exclude` mellett a git csak figyelmeztet, és nélküle
 * dönt, pedig egy ottani `!` minta a jogosultság helyreállítása után visszaengedheti a mappát.
 */
function hasUnreadableIgnoreFile(dir: string, repo: readonly string[]): boolean {
  const paths = git(dir, [...repo, "rev-parse", "--show-cdup", "--git-path", "info/exclude"]);
  if (paths.status !== 0) return true;
  const [cdup = "", exclude = ""] = paths.stdout.split("\n");
  const files = [resolve(dir, exclude)];
  let current = dir;
  // A `--show-cdup` szintenként egy `../`: a szülőtől a munkafa gyökeréig.
  for (let level = cdup.split("/").filter(Boolean).length; level > 0; level--) {
    current = dirname(current);
    files.push(join(current, ".gitignore"));
  }
  return files.some((file) => {
    try {
      accessSync(file, constants.R_OK);
      return false;
    } catch (error) {
      return !isMissing(error);
    }
  });
}

function repoRootAbove(path: string): string | undefined {
  for (let current = path; ; current = dirname(current)) {
    try {
      lstatSync(join(current, ".git"));
      return current;
    } catch (error) {
      // Ami nem olvasható, arról nem állítjuk, hogy nincs ott.
      if (!isMissing(error)) return current;
    }
    if (dirname(current) === current) return undefined;
  }
}

function isMissing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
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
  /** A kilépési kód; null, ha a git nem indítható vagy jelzés állította le. */
  readonly status: number | null;
  readonly stdout: string;
}

function git(cwd: string, args: readonly string[]): GitResult {
  try {
    const stdout = execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    });
    return { status: 0, stdout };
  } catch (error) {
    const { status } = error as { status?: number | null };
    return { status: typeof status === "number" ? status : null, stdout: "" };
  }
}
