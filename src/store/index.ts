// A letöltött levelek jegyzéke: `<out>/index.jsonl`, soronként egy levél.
// Ez egyben a „már letöltött" lista is, ezért a `download` idempotens.

import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";

import { EXIT_CODES, TarhelyError } from "../errors.js";

export interface IndexEntry {
  readonly eid: string;
  readonly mailbox: string;
  readonly receivedOn: string;
  readonly receivedAt: string;
  readonly sender: string;
  readonly type: string;
  readonly desc: string;
  readonly referencedRegistrationNumber: string | null;
  readonly note: string | null;
  /** A levél mappája az `--out` könyvtárhoz képest. */
  readonly dir: string;
  /** Az eredeti letöltött fájl neve a mappán belül. */
  readonly file: string;
  readonly extracted: readonly string[];
  readonly downloadedAt: string;
}

export const INDEX_FILE = "index.jsonl";

function parseLine(line: string): IndexEntry | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as IndexEntry)
      : null;
  } catch {
    return null;
  }
}

/**
 * Az index bejegyzései. Az utolsó nem üres sor csonka lehet (megszakadt írás): az kimarad,
 * a levél a következő futáson újra jelölt lesz. Bármely más hibás sor hiba, a fájl útjával
 * és a sor számával.
 */
export function readIndex(outDir: string): IndexEntry[] {
  const path = join(outDir, INDEX_FILE);
  if (!existsSync(path)) {
    return [];
  }
  const lines = readFileSync(path, "utf8").split("\n");
  let last = lines.length - 1;
  while (last >= 0 && lines[last]?.trim() === "") {
    last -= 1;
  }
  const entries: IndexEntry[] = [];
  lines.forEach((line, position) => {
    if (line.trim() === "") {
      return;
    }
    const entry = parseLine(line);
    if (entry !== null) {
      entries.push(entry);
    } else if (position !== last) {
      throw new TarhelyError(
        EXIT_CODES.unknown,
        `Hibás sor az index fájlban: ${path}, ${position + 1}. sor.`,
        "Javítsd vagy töröld a sort (a levél a következő futáson újra letöltődik), majd futtasd újra."
      );
    }
  });
  return entries;
}

function endsWithNewline(path: string): boolean {
  const size = statSync(path).size;
  if (size === 0) {
    return true;
  }
  const fd = openSync(path, "r");
  try {
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

// A csonka utolsó sort hozzáfűzés előtt le kell vágni, a hiányzó sorvéget pótolni: különben
// az új bejegyzés a csonka sor végére tapadna, és két levél jegyzéke is elveszne.
function healIndex(path: string): void {
  if (!existsSync(path) || endsWithNewline(path)) {
    return; // a megszakadt írás sorvég nélkül marad el: a gyakori eset a teljes fájl olvasása nélkül kész
  }
  const content = readFileSync(path, "utf8");
  if (content === "") {
    return;
  }
  const body = content.endsWith("\n") ? content.slice(0, -1) : content;
  const cut = body.lastIndexOf("\n") + 1;
  const tail = body.slice(cut);
  if (tail.trim() !== "" && parseLine(tail) === null) {
    writeFileSync(path, content.slice(0, cut), { encoding: "utf8", mode: 0o600 });
  } else if (!content.endsWith("\n")) {
    appendFileSync(path, "\n", { encoding: "utf8", mode: 0o600 });
  }
}

export function knownIds(entries: readonly IndexEntry[]): Set<string> {
  return new Set(entries.map((entry) => entry.eid));
}

export function appendIndex(outDir: string, entry: IndexEntry): void {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  // A `mode` csak a fájl létrehozásakor érvényesül: a meglévő index.jsonl
  // jogosultságait a későbbi hozzáfűzések nem bántják.
  healIndex(join(outDir, INDEX_FILE));
  appendFileSync(join(outDir, INDEX_FILE), `${JSON.stringify(entry)}\n`, {
    encoding: "utf8",
    mode: 0o600
  });
}
