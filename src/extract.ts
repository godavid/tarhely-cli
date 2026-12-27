// A letöltött zip biztonságos kibontása. A hatósági levél zipje idegen
// bemenet: kilépő útvonalat, abszolút utat vagy aránytalan méretet nem
// engedünk ki a célmappából.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, posix, sep } from "node:path";
import { crc32 } from "node:zlib";

import { unzipSync } from "fflate";

const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_ENTRIES = 2000;

export function isZip(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.subarray(0, 4).equals(ZIP_SIGNATURE);
}

/** Igaz, ha az archívumbeli név a célmappán belül marad. */
export function isSafeEntryPath(name: string): boolean {
  if (name === "" || name.includes("\0")) {
    return false;
  }
  const normalized = name.replace(/\\/g, "/");
  if (normalized.startsWith("/") || /^[a-zA-Z]:/.test(normalized)) {
    return false;
  }
  const segments = normalized.split("/");
  return (
    !segments.some((segment) => segment === "..") && segments.every((segment) => segment !== "")
  );
}

/**
 * Az ütközésvizsgálat kulcsa: két név, amelyet a macOS vagy a Windows egy fájlnak
 * vehet, azonos kulcsot kap. A sima kisbetűsítés ehhez kevés (`ß` = `ss`, `ς` = `σ`),
 * a kisbetű-nagybetű-kisbetű kör a `ẞ`-t is ide hozza. A név végi pontot és szóközt a
 * Windows elhagyja, ezért a kulcs egyik útszakaszban sem tartja meg; a csak pontból álló
 * szakasz (a `.` célmappa) marad. A kulcs szigorúbb lehet a
 * fájlrendszernél: ilyenkor a kibontás hibával áll meg, nem ír felül.
 */
export function collisionKey(path: string): string {
  const trimmed = path.replace(/([^/. ])[. ]+(?=\/|$)/g, "$1");
  return trimmed.normalize("NFC").toLowerCase().toUpperCase().toLowerCase().normalize("NFC");
}

/**
 * A központi jegyzék CRC-32 mezői a bejegyzések sorrendjében; az fflate ezt nem adja át. Az
 * `unzipSync` bejárását követi (zip64 is), és csak annak sikere után hívható, mert a
 * szerkezetet az ellenőrzi.
 */
function directoryCrcs(bytes: Buffer): number[] {
  let end = bytes.length - 22;
  while (bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  let count = bytes.readUInt16LE(end + 8);
  let offset = bytes.readUInt32LE(end + 16);
  if (end >= 20 && bytes.readUInt32LE(end - 20) === 0x07064b50) {
    const zip64 = Number(bytes.readBigUInt64LE(end - 12));
    // Az fflate a fájl vége utáni bájtokat nullának olvassa; a nullákkal kiegészített rekord ezt követi.
    const record = Buffer.alloc(56);
    record.set(bytes.subarray(zip64, zip64 + 56));
    if (record.readUInt32LE(0) === 0x06064b50) {
      count = record.readUInt32LE(32);
      offset = Number(record.readBigUInt64LE(48));
    }
  }
  const crcs: number[] = [];
  for (let i = 0; i < count; i += 1) {
    crcs.push(bytes.readUInt32LE(offset + 16));
    offset +=
      46 +
      bytes.readUInt16LE(offset + 28) +
      bytes.readUInt16LE(offset + 30) +
      bytes.readUInt16LE(offset + 32);
  }
  return crcs;
}

/**
 * Kibontja a zipet a célmappába, és visszaadja a kiírt fájlok relatív útjait.
 * Könyvtár-bejegyzést kihagy; gyanús nevű bejegyzésnél az egész kibontás
 * hibával áll meg, nem csak az adott fájl marad ki.
 */
export function extractZip(bytes: Buffer, targetDir: string): string[] {
  // A szűrő a kibontás ELŐTT fut, a központi jegyzék méretmezőiből:
  // egy apró, erősen tömörített zip így nem tudja kimeríteni a memóriát.
  // Tárolt (method 0) bejegyzésnél az fflate `size` bájtot másol, bármit is mond az
  // `originalSize`, ezért a korlát a nagyobbikat számolja.
  // A lemezre írás csak a teljes szűrés után történik, így ha valamelyik
  // korlát hibát dob, semmi nem kerül a célmappába.
  let total = 0;
  const normalizedPaths: string[] = [];
  /** Kibontandó név -> a bejegyzés sorszáma a központi jegyzékben. */
  const positions = new Map<string, number>();
  let entryCount = 0;
  const entries = unzipSync(new Uint8Array(bytes), {
    filter(info) {
      entryCount += 1;
      if (entryCount > MAX_ENTRIES) {
        throw new Error("A zip bejegyzésszáma meghaladja a 2000-es korlátot.");
      }
      if (info.name.endsWith("/")) {
        return false;
      }
      if (!isSafeEntryPath(info.name)) {
        throw new Error(`Gyanús útvonal a zipben, a kibontás leáll: ${info.name}`);
      }
      total += Math.max(info.size, info.originalSize);
      if (total > MAX_TOTAL_BYTES) {
        throw new Error("A zip kibontott mérete meghaladja a 200 MB-os korlátot.");
      }
      normalizedPaths.push(collisionKey(posix.normalize(info.name.replace(/\\/g, "/"))));
      positions.set(info.name, entryCount - 1);
      return true;
    }
  });
  const targets = new Set(normalizedPaths);
  const nestedConflict = normalizedPaths.some((name) => {
    for (let parent = posix.dirname(name); parent !== "."; parent = posix.dirname(parent)) {
      if (targets.has(parent)) return true;
    }
    return false;
  });
  if (targets.size !== normalizedPaths.length || targets.has(".") || nestedConflict) {
    throw new Error("Ütköző útvonalak a zipben, a kibontás leáll.");
  }
  // Az fflate 0.8.4 az eredményt `Object.create(null)`-lal építi, így a `__proto__`
  // nevű bejegyzés is saját kulcs. Védőőr marad: a szűrőn átment nevek száma nem
  // térhet el a kibontottakétól, különben egy bejegyzés némán kimaradna.
  if (Object.keys(entries).length !== normalizedPaths.length) {
    throw new Error("A zip egy bejegyzése nem bontható ki (gyanús név), a kibontás leáll.");
  }
  // Az fflate a deklarált méretű pufferbe bont: a hamis, kicsi méret csonka fájlt adna.
  const crcs = directoryCrcs(bytes);
  for (const [name, data] of Object.entries(entries)) {
    if (crc32(data) !== crcs[positions.get(name) ?? -1]) {
      throw new Error(`A zip bejegyzése sérült vagy hamis méretű, a kibontás leáll: ${name}`);
    }
  }
  const written: string[] = [];

  for (const [name, data] of Object.entries(entries)) {
    const relative = name.replace(/\\/g, "/").split(posix.sep).join(sep);
    const target = join(targetDir, relative);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, data, { mode: 0o600 });
    written.push(relative);
  }

  return written;
}
