import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extractZip, isSafeEntryPath, isZip } from "../src/extract.js";

describe("isZip", () => {
  it("returns true for buffer starting with zip signature", () => {
    expect(isZip(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).toBe(true);
  });

  it("returns false for non-zip data", () => {
    expect(isZip(Buffer.from("nem-zip-tartalom"))).toBe(false);
  });

  it("returns false for buffer shorter than 4 bytes", () => {
    expect(isZip(Buffer.from([0x50, 0x4b]))).toBe(false);
  });
});

describe("isSafeEntryPath", () => {
  it("accepts simple relative file path", () => {
    expect(isSafeEntryPath("dokumentum.pdf")).toBe(true);
  });

  it("accepts nested relative file path", () => {
    expect(isSafeEntryPath("almappa/dokumentum.pdf")).toBe(true);
  });

  it("rejects empty path", () => {
    expect(isSafeEntryPath("")).toBe(false);
  });

  it("rejects path with null byte", () => {
    expect(isSafeEntryPath("file\0.txt")).toBe(false);
  });

  it("rejects posix absolute path", () => {
    expect(isSafeEntryPath("/var/log/level.pdf")).toBe(false);
  });

  it("rejects Windows absolute drive path with backslash", () => {
    expect(isSafeEntryPath("C:\\mappa\\level.pdf")).toBe(false);
  });

  it("rejects Windows absolute drive path with forward slash", () => {
    expect(isSafeEntryPath("C:/mappa/level.pdf")).toBe(false);
  });

  it("rejects parent directory traversal", () => {
    expect(isSafeEntryPath("../kilepo.pdf")).toBe(false);
  });

  it("rejects nested parent directory traversal", () => {
    expect(isSafeEntryPath("mappa/../../kilepo.pdf")).toBe(false);
  });

  it("rejects bare parent directory segment", () => {
    expect(isSafeEntryPath("..")).toBe(false);
  });

  it("rejects empty segments from double slashes", () => {
    expect(isSafeEntryPath("mappa//level.pdf")).toBe(false);
  });
});

function buildManyEntryZip(entryCount: number): Buffer {
  const files: Record<string, Uint8Array> = {};
  for (let index = 0; index < entryCount; index++) {
    files[`bejegyzes-${index}.txt`] = new Uint8Array(0);
  }
  return Buffer.from(zipSync(files));
}

/** A központi jegyzék első bejegyzésének kibontott méretét (+24) átírja. */
function declareUncompressedSize(zip: Buffer, size: number): Buffer {
  const patched = Buffer.from(zip);
  const directory = patched.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  expect(directory).toBeGreaterThanOrEqual(0);
  patched.writeUInt32LE(size, directory + 24);
  return patched;
}

describe("extractZip", () => {
  it.each(
    (
      [
        ["a", "a/b"],
        ["A", "a"],
        ["a/b", "a\\b"],
        ["a/./b", "a/b"],
        ["é", "e\u0301"],
        ["ß.txt", "ss.txt"],
        ["a.txt", "a.txt."],
        ["a.txt", "a.txt "],
        ["mappa./a.txt", "mappa/a.txt"],
        ["\u1e9e.txt", "ss.txt"],
        ["\u03c2", "\u03c3"]
      ] as const
    ).flatMap<[string, string]>(([a, b]) => [
      [a, b],
      [b, a]
    ])
  )("rejects conflicting %s and %s before writing", (a, b) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-conflict-"));
    try {
      const zip = Buffer.from(
        zipSync({ "safe.txt": Buffer.from("ok"), [a]: Buffer.from("a"), [b]: Buffer.from("b") })
      );
      expect(() => extractZip(zip, tmpDir)).toThrow("Ütköző útvonalak");
      expect(fs.readdirSync(tmpDir)).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts zip entries to target directory and returns relative paths", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    const zipData = Buffer.from(
      zipSync({
        "irat.pdf": Buffer.from("tartalom")
      })
    );
    const written = extractZip(zipData, tmpDir);
    expect(written).toEqual(["irat.pdf"]);
  });

  it("writes extracted file content to disk correctly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    const zipData = Buffer.from(
      zipSync({
        "irat.pdf": Buffer.from("Példa Kft. határozat")
      })
    );
    extractZip(zipData, tmpDir);
    expect(fs.readFileSync(path.join(tmpDir, "irat.pdf"), "utf8")).toBe("Példa Kft. határozat");
  });

  it("skips directory entries ending with slash", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    const zipData = Buffer.from(
      zipSync({
        "konyvtar/": new Uint8Array(0),
        "konyvtar/irat.pdf": Buffer.from("belso tartalom")
      })
    );
    const written = extractZip(zipData, tmpDir);
    expect(written).toEqual([path.join("konyvtar", "irat.pdf")]);
  });

  it("throws an error when zip contains an unsafe traversal path", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    const zipData = Buffer.from(
      zipSync({
        "../gonosz.txt": Buffer.from("kilepes")
      })
    );
    expect(() => extractZip(zipData, tmpDir)).toThrow("Gyanús útvonal a zipben");
  });

  it("throws when the zip contains more than 2000 entries and writes no files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    const zipData = buildManyEntryZip(2001);
    expect(() => extractZip(zipData, tmpDir)).toThrow(
      "A zip bejegyzésszáma meghaladja a 2000-es korlátot."
    );
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  });

  it("rejects a zip whose declared uncompressed size exceeds 200 MB and writes no files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    try {
      // Tárolt (level 0) bejegyzés: az fflate 0.8.4 a tömörített bejegyzések
      // hihetetlen arányát (`originalSize` > 1032 x tömörített méret) már a
      // szűrő előtt elutasítja, a tárolt bejegyzésen viszont a mi korlátunk dönt.
      const zip = Buffer.from(zipSync({ "irat.pdf": Buffer.from("tartalom") }, { level: 0 }));
      const oversized = declareUncompressedSize(zip, 201 * 1024 * 1024);
      expect(() => extractZip(oversized, tmpDir)).toThrow(
        "A zip kibontott mérete meghaladja a 200 MB-os korlátot."
      );
      expect(fs.readdirSync(tmpDir)).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("counts the copied bytes of a stored entry that declares a smaller size", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    try {
      const zip = Buffer.from(
        zipSync({ "a.txt": new Uint8Array(1), "b.txt": new Uint8Array(100) }, { level: 0 })
      );
      const patched = declareUncompressedSize(zip, 200 * 1024 * 1024 - 10);
      const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
      const second = patched.indexOf(signature, patched.indexOf(signature) + 1);
      expect(second).toBeGreaterThanOrEqual(0);
      patched.writeUInt32LE(0, second + 24);
      expect(() => extractZip(patched, tmpDir)).toThrow(
        "A zip kibontott mérete meghaladja a 200 MB-os korlátot."
      );
      expect(fs.readdirSync(tmpDir)).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects a deflated entry that declares a smaller size and writes no truncated file", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    try {
      const zip = Buffer.from(zipSync({ "a.txt": new Uint8Array(500).fill(65) }));
      expect(() => extractZip(declareUncompressedSize(zip, 7), tmpDir)).toThrow(
        "A zip bejegyzése sérült vagy hamis méretű, a kibontás leáll: a.txt"
      );
      expect(fs.readdirSync(tmpDir)).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts a zip whose zip64 locator points outside the file, as fflate does", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    try {
      const zip = Buffer.from(zipSync({ "a.txt": new Uint8Array(3) }));
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(2n ** 40n, 8);
      const end = zip.length - 22;
      const patched = Buffer.concat([zip.subarray(0, end), locator, zip.subarray(end)]);
      expect(extractZip(patched, tmpDir)).toEqual(["a.txt"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("reads a zip64 end record that runs past the end of the file, as fflate does", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    try {
      const zip = Buffer.from(zipSync({ "a.txt": new Uint8Array([1, 2, 3]) }));
      const end = zip.length - 22;
      const locator = Buffer.alloc(20);
      locator.writeUInt32LE(0x07064b50, 0);
      locator.writeBigUInt64LE(BigInt(end + 20 + 22), 8);
      const classic = Buffer.from(zip.subarray(end));
      // A klasszikus záró rekord rossz címe: csak a zip64-rekordé vezet a jegyzékhez.
      classic.writeUInt32LE(0, 16);
      classic.writeUInt16LE(52, 20);
      const record = Buffer.alloc(52);
      record.writeUInt32LE(0x06064b50, 0);
      record.writeUInt32LE(1, 32);
      record.writeUInt32LE(zip.readUInt32LE(end + 16), 48);
      const patched = Buffer.concat([zip.subarray(0, end), locator, classic, record]);
      expect(extractZip(patched, tmpDir)).toEqual(["a.txt"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("rejects a deflated entry that declares an impossible compression ratio and writes no files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    try {
      const zip = Buffer.from(zipSync({ "irat.pdf": Buffer.from("tartalom") }));
      const oversized = declareUncompressedSize(zip, 201 * 1024 * 1024);
      expect(() => extractZip(oversized, tmpDir)).toThrow("invalid zip data");
      expect(fs.readdirSync(tmpDir)).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("extracts a zip with exactly 2000 entries", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
    const zipData = buildManyEntryZip(2000);
    const written = extractZip(zipData, tmpDir);
    expect(written).toHaveLength(2000);
  });

  it.skipIf(process.platform === "win32")(
    "creates directories with 0o700 mode and extracted files with 0o600 mode",
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-test-"));
      const zipData = Buffer.from(
        zipSync({
          "almappa/irat.pdf": Buffer.from("tartalom")
        })
      );
      extractZip(zipData, tmpDir);
      expect(fs.statSync(path.join(tmpDir, "almappa")).mode & 0o777).toBe(0o700);
      expect(fs.statSync(path.join(tmpDir, "almappa", "irat.pdf")).mode & 0o777).toBe(0o600);
    }
  );
});

describe("extractZip with a __proto__ entry", () => {
  it("extracts an entry named __proto__ instead of silently dropping it", () => {
    const zip = Buffer.from(
      zipSync({ __prota__: Buffer.from("rejtett"), "ok.txt": Buffer.from("rendben") })
    );
    // A név bájtjai a helyi és a központi fejlécben is: azonos hosszú átírás.
    const patched = Buffer.from(
      zip.toString("latin1").replaceAll("__prota__", "__proto__"),
      "latin1"
    );
    const target = fs.mkdtempSync(path.join(os.tmpdir(), "tarhely-extract-"));
    try {
      expect(extractZip(patched, target).sort()).toEqual(["__proto__", "ok.txt"]);
      expect(fs.readFileSync(path.join(target, "__proto__"), "utf8")).toBe("rejtett");
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  });
});
