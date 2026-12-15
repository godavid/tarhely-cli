// Kimenet a felhasználónak és az agentnek.
//
// Ember: lépésnapló a stderr-re, eredmény a stdout-ra szövegesen.
// Agent (`--json`): a stdout-ra EGYETLEN JSON-objektum a végén, a lépések
// benne; a stderr csendes. Így a stdout mindig gépileg feldolgozható.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";

import type { Page } from "playwright";

import { EXIT_CODES, type ExitCode, exitCodeOf, TarhelyError } from "./errors.js";
import type { StepFn } from "./kau/login.js";
import { assertOutDirNotCommittable } from "./outdir.js";

/** A macOS ACL a 0700 mód mellett is adhat jogot. Az @ elfedheti a + jelet. */
function hasPrivateAcl(dir: string): boolean {
  if (process.platform !== "darwin") return true;
  const result = spawnSync("/bin/ls", ["-den", "."], {
    cwd: dir,
    encoding: "utf8",
    env: { LC_ALL: "C" }
  });
  if (result.status !== 0 || result.stderr) return false;
  const [entry, ...rules] = result.stdout.trimEnd().split("\n");
  return (
    entry?.startsWith("d") === true &&
    rules.every((rule) => /^ *\d+: \S+ (?:inherited )?deny /.test(rule))
  );
}

/** Új fájllal cseréljük le a régit, így nem örököljük az ACL-jét és nem követünk linket. */
function writePrivate(path: string, data: string | Uint8Array): void {
  const temp = `${path}.${randomUUID()}`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, data);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
}

export interface StepEntry {
  readonly step: string;
  readonly ok: boolean;
  readonly detail: string | null;
  readonly at: string;
}

export interface Reporter {
  readonly json: boolean;
  readonly step: StepFn;
  readonly steps: readonly StepEntry[];
  /** Emberi üzenet; JSON-módban elnyeli. */
  info(message: string): void;
  /** Sikeres befejezés: kiírja az eredményt, visszaadja a kilépési kódot. */
  finish(result: Record<string, unknown>, code?: ExitCode): ExitCode;
  /** Hiba: kiírja az üzenetet és a tanácsot, visszaadja a kilépési kódot. */
  fail(error: unknown): ExitCode;
  /** Diagnosztika hibánál: képernyőkép + accessibility-fa, ha van `--debug-dir`. */
  capture(page: Page, name: string): Promise<void>;
}

export interface ReporterOptions {
  readonly json: boolean;
  readonly debugDir: string | null;
  readonly stdout?: NodeJS.WritableStream;
  readonly stderr?: NodeJS.WritableStream;
}

export function createReporter(options: ReporterOptions): Reporter {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const steps: StepEntry[] = [];

  const reporter: Reporter = {
    json: options.json,
    steps,
    step(name, ok, detail) {
      const entry: StepEntry = {
        step: name,
        ok,
        detail: detail ?? null,
        at: new Date().toISOString()
      };
      steps.push(entry);
      if (!options.json) {
        stderr.write(`${ok ? "·" : "✗"} ${name}${entry.detail ? ` — ${entry.detail}` : ""}\n`);
      }
    },
    info(message) {
      if (!options.json) {
        stderr.write(`${message}\n`);
      }
    },
    finish(result, code = EXIT_CODES.ok) {
      if (options.json) {
        stdout.write(`${JSON.stringify({ ok: code === EXIT_CODES.ok, code, ...result, steps })}\n`);
      }
      return code;
    },
    fail(error) {
      const code = exitCodeOf(error);
      const message = error instanceof Error ? error.message : String(error);
      const hint = error instanceof TarhelyError ? error.hint : null;
      if (options.json) {
        stdout.write(`${JSON.stringify({ ok: false, code, error: message, hint, steps })}\n`);
      } else {
        stderr.write(`Hiba: ${message}\n`);
        if (hint) {
          stderr.write(`Tanács: ${hint}\n`);
        }
      }
      return code;
    },
    async capture(page, name) {
      if (options.debugDir === null) {
        return;
      }
      try {
        // A kép és az aria-snapshot a belépés utáni lap leveleit mutathatja: csak git-őrrel
        // védett mappába, csak a tulajdonosnak olvashatóan íródik (AGENTS.md, Diagnosztika).
        assertOutDirNotCommittable(options.debugDir, "debug");
        if (!process.geteuid) {
          throw new Error(
            "A diagnosztika mentése kimaradt. Ezen a rendszeren nem ellenőrizhető a --debug-dir mappa jogosultsága."
          );
        }
        mkdirSync(options.debugDir, { recursive: true, mode: 0o700 });
        const debugDir = realpathSync(options.debugDir);
        const dir = statSync(debugDir);
        if (dir.uid !== process.geteuid() || (dir.mode & 0o077) !== 0 || !hasPrivateAcl(debugDir)) {
          throw new Error(
            "A diagnosztika mentése kimaradt. A --debug-dir kapcsolóval adj meg egy saját, csak számodra hozzáférhető mappát (0700)."
          );
        }
        const png = await page.screenshot({ fullPage: true });
        writePrivate(join(debugDir, `${name}.png`), png);
        const aria = await page.locator("body").ariaSnapshot();
        writePrivate(join(debugDir, `${name}.aria.yaml`), aria);
        reporter.step(`debug:${name}`, true, options.debugDir);
      } catch (error) {
        reporter.step(
          `debug:${name}`,
          false,
          error instanceof Error ? error.message : String(error)
        );
      }
    }
  };
  return reporter;
}
