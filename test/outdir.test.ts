import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { TarhelyError } from "../src/errors.js";
import { parseCli } from "../src/main.js";
import { assertOutDirNotCommittable } from "../src/outdir.js";

const repoRoot = resolve(import.meta.dirname, "..");
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "tarhely-outdir-"));
  dirs.push(dir);
  return dir;
}

function tempRepo(gitignore?: string): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  if (gitignore !== undefined) writeFileSync(join(dir, ".gitignore"), gitignore);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("assertOutDirNotCommittable", () => {
  it("keeps the default --out directory ignored in this repository", () => {
    const outDir = join(repoRoot, parseCli(["download"]).outDir);
    expect(() => assertOutDirNotCommittable(outDir)).not.toThrow();
  });

  it("refuses a directory inside a git work tree that is not ignored", () => {
    const repo = tempRepo();
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("refuses when only the index file pattern is ignored", () => {
    const repo = tempRepo("*.jsonl\n");
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely"))).toThrow(TarhelyError);
  });

  it("names the --debug-dir in the error for a debug directory", () => {
    const repo = tempRepo();
    expect(() => assertOutDirNotCommittable(join(repo, "debug"), "debug")).toThrow(/--debug-dir/);
  });

  it("allows an ignored directory even before it exists", () => {
    const repo = tempRepo("/tarhely/\n");
    expect(() => assertOutDirNotCommittable(join(repo, "tarhely", "nested"))).not.toThrow();
  });

  it("allows a directory outside any git work tree", () => {
    expect(() => assertOutDirNotCommittable(join(tempDir(), "tarhely"))).not.toThrow();
  });
});

describe("assertOutDirNotCommittable through a symlink", () => {
  // A git 128-as kóddal lép ki, ha az útvonalban symlink van: az őr nem engedheti át némán.
  function symlinkToRepoDir(): { repo: string; link: string } {
    const repo = tempRepo();
    mkdirSync(join(repo, "data"));
    const link = join(tempDir(), "link");
    symlinkSync(join(repo, "data"), link);
    return { repo, link };
  }

  it("refuses an --out path that is a symlink to a non-ignored work tree folder", () => {
    const { link } = symlinkToRepoDir();
    expect(() => assertOutDirNotCommittable(join(link, "out"))).toThrow(/git-repóban van/);
  });

  it("refuses a --debug-dir path that is a symlink to a non-ignored work tree folder", () => {
    const { link } = symlinkToRepoDir();
    expect(() => assertOutDirNotCommittable(join(link, "debug"), "debug")).toThrow(/--debug-dir/);
  });

  it("allows a symlink to an ignored work tree folder", () => {
    const repo = tempRepo("/data/\n");
    mkdirSync(join(repo, "data"));
    const link = join(tempDir(), "link");
    symlinkSync(join(repo, "data"), link);
    expect(() => assertOutDirNotCommittable(join(link, "out"))).not.toThrow();
  });

  it("allows a symlink to a folder outside any git work tree", () => {
    const target = tempDir();
    const link = join(tempDir(), "link");
    symlinkSync(target, link);
    expect(() => assertOutDirNotCommittable(join(link, "out"))).not.toThrow();
  });
});
